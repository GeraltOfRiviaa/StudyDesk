import errno
import logging
import os
import re
import stat
import sys
from contextlib import ExitStack, contextmanager
from hashlib import sha256
from pathlib import Path
from shutil import disk_usage
from tempfile import NamedTemporaryFile
from typing import BinaryIO

from bson import ObjectId

from models.types import MimeTypesEnum


logger = logging.getLogger(__name__)
_APP_DIRECTORY = Path(__file__).resolve().parents[1]
_EXTENSIONS = {MimeTypesEnum.pdf: "pdf", MimeTypesEnum.png: "png", MimeTypesEnum.jpeg: "jpg"}
_EXTENSION_CHOICES = "|".join(_EXTENSIONS.values())
_MANAGED_PATH = re.compile(rf"[0-9a-f]{{24}}/[0-9a-f]{{24}}\.(?:{_EXTENSION_CHOICES})(?:\.tmp)?")
_OWNER_DIRECTORY = re.compile(r"[0-9a-f]{24}")
_RECOVERY_STATE = ".studydesk-recovery.json"
_RECOVERY_STAGE = _RECOVERY_STATE + ".tmp"
_RECOVERY_STATE_LIMIT = 4096
StorageIdentity = tuple[int, int]


class StorageError(RuntimeError):
    pass


class ContentIntegrityError(StorageError):
    pass


class PublicationError(StorageError):
    def __init__(self, *, artifacts_removed: bool):
        super().__init__("Could not publish the managed file.")
        self.artifacts_removed = artifacts_removed


def _entry_mode(path: Path) -> int:
    # lstat inspects the entry itself, including when a link's target is missing.
    entry = path.lstat()
    windows_reparse_point = os.name == "nt" and entry.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
    if stat.S_ISLNK(entry.st_mode) or windows_reparse_point:
        raise StorageError(f"Storage paths cannot contain symbolic links or reparse points: {path}")
    return entry.st_mode


def _validate_root(root: Path) -> Path:
    if not root.is_absolute() or ".." in root.parts:
        raise StorageError("FILE_STORAGE_ROOT must be an absolute directory without traversal.")

    # Check ancestors before descending so an existing symlink cannot redirect the next check.
    for directory in (*reversed(root.parents), root):
        if not stat.S_ISDIR(_entry_mode(directory)):
            raise StorageError(f"FILE_STORAGE_ROOT requires a directory at {directory}.")

    root = root.resolve(strict=True)
    if root.is_relative_to(_APP_DIRECTORY) or _APP_DIRECTORY.is_relative_to(root):
        raise StorageError("FILE_STORAGE_ROOT must be separate from the application directory.")
    return root


def _storage_identity(entry: os.stat_result) -> StorageIdentity:
    return entry.st_dev, entry.st_ino


def inspect_storage_identity(root: Path) -> StorageIdentity:
    """Check root identity without writing to the volume."""
    return _storage_identity(_validate_root(root).lstat())


def verify_storage(root: Path) -> StorageIdentity:
    """Check that the process can use the provisioned root. Run in a worker thread."""
    try:
        directory = _validate_root(root)
        identity = _storage_identity(directory.lstat())
        _probe_storage(directory)
        if _storage_identity(directory.lstat()) != identity:
            raise StorageError("FILE_STORAGE_ROOT changed during verification.")
        return identity
    except OSError as error:
        raise StorageError(f"FILE_STORAGE_ROOT is unusable: {error}") from error


def _probe_storage(root: Path) -> None:
    probe_path = None
    verification_failed = False
    try:
        # Close before unlinking so the same cleanup works on Windows and Linux.
        with NamedTemporaryFile(
            dir=root, prefix=".studydesk-probe-", suffix=".tmp", delete=False, buffering=0,
        ) as probe:
            probe_path = Path(probe.name)
            if probe.write(b"1") != 1:
                raise StorageError("FILE_STORAGE_ROOT probe write was incomplete.")
            probe.seek(0)
            if probe.read(1) != b"1":
                raise StorageError("FILE_STORAGE_ROOT probe could not be read back.")
    except BaseException:
        verification_failed = True
        raise
    finally:
        if probe_path is not None:
            try:
                probe_path.unlink(missing_ok=True)
            except OSError:
                if not verification_failed:
                    raise
                # Preserve the startup error and report the probe that remains.
                logger.exception("Could not remove storage verification probe %s", probe_path)


def generate_storage_path(user_id: ObjectId, file_id: ObjectId, mime_type: MimeTypesEnum) -> str:
    if not isinstance(user_id, ObjectId) or not isinstance(file_id, ObjectId):
        raise StorageError("Managed storage paths require BSON ObjectIds.")
    extension = _EXTENSIONS.get(mime_type)
    if extension is None:
        raise StorageError("Unsupported MIME type for managed storage.")
    return f"{user_id}/{file_id}.{extension}"


def resolve_storage_path(root: Path, relative_path: str) -> Path:
    """Check a managed path without opening it. Run in a worker thread."""
    # Match the whole string before joining. This rejects absolute and traversal paths on either OS.
    if not _MANAGED_PATH.fullmatch(relative_path):
        raise StorageError("Invalid managed storage path.")

    target = _validate_root(root) / relative_path
    try:
        if not stat.S_ISDIR(_entry_mode(target.parent)):
            raise StorageError("Managed storage parent must be a directory.")
        if not stat.S_ISREG(_entry_mode(target)):
            raise StorageError("Managed storage destination must be a regular file.")
    except FileNotFoundError:
        # A valid owner directory or destination may not have been created yet.
        pass
    return target


def open_managed_file(
    root: Path, storage_path: str, user_id: ObjectId, file_id: ObjectId, mime_type: MimeTypesEnum,
) -> BinaryIO:
    """Open the expected managed entry for reading. Run in a worker thread."""
    expected_path = validate_managed_file_path(storage_path, user_id, file_id, mime_type)
    if sys.platform != "linux":
        raise StorageError("Managed file access requires the Linux runtime.")
    owner_name, filename = expected_path.split("/", 1)
    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = None
    try:
        with ExitStack() as directories:
            root_fd = os.open(_validate_root(root), directory_flags)
            directories.callback(os.close, root_fd)
            try:
                owner_fd = os.open(owner_name, directory_flags, dir_fd=root_fd)
                directories.callback(os.close, owner_fd)
                entry = os.stat(filename, dir_fd=owner_fd, follow_symlinks=False)
                if not stat.S_ISREG(entry.st_mode):
                    raise ContentIntegrityError("Managed content is not a regular file.")
                # Nonblocking open avoids waiting on a FIFO swapped in after the entry check.
                fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=owner_fd)
            except OSError as error:
                if error.errno in {errno.ENOENT, errno.ELOOP, errno.ENOTDIR}:
                    raise ContentIntegrityError("Managed content is missing or has an unsafe path.") from error
                raise
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise ContentIntegrityError("Opened content is not a regular file.")
        return os.fdopen(fd, "rb")
    except BaseException:
        if fd is not None:
            os.close(fd)
        raise


def validate_managed_file_path(
    storage_path: str, user_id: ObjectId, file_id: ObjectId, mime_type: MimeTypesEnum,
) -> str:
    expected_path = generate_storage_path(user_id, file_id, mime_type)
    if storage_path != expected_path:
        raise ContentIntegrityError("Stored path does not match the file identity.")
    return expected_path


@contextmanager
def _open_verified_root(root: Path, identity: StorageIdentity):
    if sys.platform != "linux":
        raise StorageError("Managed storage operations require the Linux runtime.")
    fd = os.open(_validate_root(root), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        # A provisioned mount can disappear while leaving an empty directory at its path.
        if _storage_identity(os.fstat(fd)) != identity:
            raise StorageError("FILE_STORAGE_ROOT differs from the verified directory.")
        yield fd
    finally:
        os.close(fd)


def check_storage_identity(root: Path, identity: StorageIdentity) -> None:
    with _open_verified_root(root, identity):
        pass


def read_recovery_state(root: Path, identity: StorageIdentity) -> bytes | None:
    with _open_verified_root(root, identity) as root_fd:
        try:
            fd = os.open(_RECOVERY_STATE, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root_fd)
        except FileNotFoundError:
            try:
                os.stat(_RECOVERY_STAGE, dir_fd=root_fd, follow_symlinks=False)
            except FileNotFoundError:
                return None
            raise StorageError("Recovery state is missing but its staging entry remains. Inspect the paired volume.") from None
        with os.fdopen(fd, "rb") as source:
            if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                raise StorageError("Recovery state is not a regular file.")
            data = source.read(_RECOVERY_STATE_LIMIT + 1)
            if len(data) > _RECOVERY_STATE_LIMIT:
                raise StorageError("Recovery state is too large.")
            return data


def write_recovery_state(root: Path, identity: StorageIdentity, data: bytes, *, create: bool = False) -> None:
    with _open_verified_root(root, identity) as root_fd:
        try:
            current = os.stat(_RECOVERY_STATE, dir_fd=root_fd, follow_symlinks=False)
        except FileNotFoundError:
            if not create:
                raise StorageError("The paired recovery state disappeared.") from None
        else:
            if create or not stat.S_ISREG(current.st_mode):
                raise StorageError("Refusing to overwrite an existing or unsafe recovery state.")

        # A previous process may have crashed before renaming a staged state update.
        try:
            stage = os.stat(_RECOVERY_STAGE, dir_fd=root_fd, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            if not stat.S_ISREG(stage.st_mode):
                raise StorageError("The recovery state staging entry is unsafe.")
            os.unlink(_RECOVERY_STAGE, dir_fd=root_fd)

        fd = os.open(_RECOVERY_STAGE, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=root_fd)
        with os.fdopen(fd, "wb") as destination:
            destination.write(data)
            destination.flush()
            os.fsync(destination.fileno())
        if create:
            # Atomic exclusive creation keeps the offline bind from replacing a marker.
            os.link(_RECOVERY_STAGE, _RECOVERY_STATE, src_dir_fd=root_fd, dst_dir_fd=root_fd, follow_symlinks=False)
            os.unlink(_RECOVERY_STAGE, dir_fd=root_fd)
        else:
            os.replace(_RECOVERY_STAGE, _RECOVERY_STATE, src_dir_fd=root_fd, dst_dir_fd=root_fd)
        os.fsync(root_fd)


def iter_managed_entries(root: Path, identity: StorageIdentity):
    """Yield canonical paths and whether each entry is safe to remove. Run in a worker thread."""
    with _open_verified_root(root, identity) as root_fd, os.scandir(root_fd) as owners:
        for owner in owners:
            if owner.name in {_RECOVERY_STATE, _RECOVERY_STAGE}:
                if not owner.is_file(follow_symlinks=False):
                    logger.warning("Preserving unsafe recovery state entry %r", owner.name)
                continue
            if not _OWNER_DIRECTORY.fullmatch(owner.name) or not owner.is_dir(follow_symlinks=False):
                logger.warning("Preserving unknown or unsafe storage entry %r", owner.name)
                continue
            fd = os.open(owner.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
            try:
                with os.scandir(fd) as entries:
                    for entry in entries:
                        path = f"{owner.name}/{entry.name}"
                        if not _MANAGED_PATH.fullmatch(path):
                            logger.warning("Preserving unknown storage entry %r", path)
                            continue
                        regular = entry.is_file(follow_symlinks=False)
                        if not regular:
                            logger.warning("Preserving unsafe managed storage entry %r", path)
                        yield path, regular
            finally:
                os.close(fd)


def remove_managed_file(root: Path, identity: StorageIdentity, relative_path: str) -> None:
    """Unlink the final file and its stage under the verified root. Run in a worker thread."""
    if not _MANAGED_PATH.fullmatch(relative_path) or relative_path.endswith(".tmp"):
        raise StorageError("Invalid managed deletion path.")
    owner_name, filename = relative_path.split("/", 1)
    _unlink_entries(root, identity, owner_name, (filename, filename + ".tmp"))


def remove_managed_entry(root: Path, identity: StorageIdentity, relative_path: str) -> None:
    if not _MANAGED_PATH.fullmatch(relative_path):
        raise StorageError("Invalid managed deletion path.")
    owner_name, filename = relative_path.split("/", 1)
    _unlink_entries(root, identity, owner_name, (filename,))


def _unlink_entries(root: Path, identity: StorageIdentity, owner_name: str, names: tuple[str, ...]) -> None:
    with _open_verified_root(root, identity) as root_fd:
        try:
            owner_fd = os.open(owner_name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
        except FileNotFoundError:
            os.fsync(root_fd)
            return
        try:
            # Inspect both entries before removing either. The account lock serializes managed writes.
            present = []
            for name in names:
                try:
                    entry = os.stat(name, dir_fd=owner_fd, follow_symlinks=False)
                except FileNotFoundError:
                    continue
                if not stat.S_ISREG(entry.st_mode):
                    raise StorageError("Managed deletion requires regular file entries.")
                present.append(name)
            for name in present:
                try:
                    os.unlink(name, dir_fd=owner_fd)
                except FileNotFoundError:
                    pass
            # Retry a directory sync even if an earlier attempt already unlinked both names.
            os.fsync(owner_fd)
        finally:
            os.close(owner_fd)


def remove_empty_owner_directory(root: Path, identity: StorageIdentity, user_id: ObjectId) -> None:
    """Remove an empty managed owner directory. Run in a worker thread."""
    if sys.platform != "linux":
        return
    if not isinstance(user_id, ObjectId):
        raise StorageError("Managed owner directories require a BSON ObjectId.")
    name = str(user_id)
    with _open_verified_root(root, identity) as root_fd:
        try:
            entry = os.stat(name, dir_fd=root_fd, follow_symlinks=False)
            if not stat.S_ISDIR(entry.st_mode):
                raise StorageError("Managed owner entry is not a directory.")
            os.rmdir(name, dir_fd=root_fd)
        except OSError as error:
            if error.errno not in {errno.ENOENT, errno.ENOTEMPTY, errno.EEXIST}:
                raise
        else:
            os.fsync(root_fd)


def verify_file_content(source: BinaryIO, size: int, checksum: str) -> None:
    """Verify the opened handle before sending any bytes. Run in a worker thread."""
    if type(size) is not int or size <= 0 or os.fstat(source.fileno()).st_size != size:
        raise ContentIntegrityError("Managed content size does not match metadata.")

    digest = sha256()
    remaining = size
    while remaining:
        chunk = source.read(min(remaining, 1024 * 1024))
        if not chunk:
            raise ContentIntegrityError("Managed content ended before its recorded size.")
        digest.update(chunk)
        remaining -= len(chunk)
    if source.read(1):
        raise ContentIntegrityError("Managed content exceeds its recorded size.")
    if digest.hexdigest() != checksum:
        raise ContentIntegrityError("Managed content checksum does not match metadata.")


def available_disk_bytes(root: Path) -> int:
    return disk_usage(_validate_root(root)).free


def publish_file(root: Path, relative_path: str, source: BinaryIO, size: int) -> None:
    """Stage and rename an upload on Linux. Run in a worker thread."""
    if not _MANAGED_PATH.fullmatch(relative_path) or relative_path.endswith(".tmp"):
        raise StorageError("Invalid managed destination.")
    owner_name, filename = relative_path.split("/", 1)

    # Keep directory descriptors open so a renamed path cannot redirect the write or cleanup.
    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    with ExitStack() as directories:
        root_fd = os.open(_validate_root(root), directory_flags)
        directories.callback(os.close, root_fd)
        try:
            os.mkdir(owner_name, mode=0o700, dir_fd=root_fd)
        except FileExistsError:
            pass
        else:
            os.fsync(root_fd)
        owner_fd = os.open(owner_name, directory_flags, dir_fd=root_fd)
        directories.callback(os.close, owner_fd)
        _write_and_rename(owner_fd, filename, source, size)


def _entry_exists(directory: int, name: str) -> bool:
    try:
        os.stat(name, dir_fd=directory, follow_symlinks=False)
    except FileNotFoundError:
        return False
    return True


def _write_and_rename(directory: int, filename: str, source: BinaryIO, size: int) -> None:
    staging = filename + ".tmp"
    owned_name = None
    try:
        if _entry_exists(directory, filename):
            raise StorageError("Managed file destination already exists.")
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(staging, flags, 0o600, dir_fd=directory)
        owned_name = staging
        with os.fdopen(fd, "wb") as destination:
            source.seek(0)
            remaining = size
            while remaining:
                chunk = source.read(min(remaining, 1024 * 1024))
                if not chunk:
                    raise StorageError("Upload ended before its validated size.")
                destination.write(chunk)
                remaining -= len(chunk)
            if source.read(1):
                raise StorageError("Upload exceeds its validated size.")
            destination.flush()
            os.fsync(destination.fileno())

        # Uploads are the sole writers of these generated names under the upload lock.
        if _entry_exists(directory, filename):
            raise StorageError("Managed file destination already exists.")
        os.rename(staging, filename, src_dir_fd=directory, dst_dir_fd=directory)
        owned_name = filename
        os.fsync(directory)
    except (OSError, StorageError) as error:
        try:
            if owned_name is not None:
                os.unlink(owned_name, dir_fd=directory)
                os.fsync(directory)
            artifacts_removed = not (_entry_exists(directory, filename) or _entry_exists(directory, staging))
        except OSError:
            logger.exception("Could not clean up managed upload %s", filename)
            artifacts_removed = False
        raise PublicationError(artifacts_removed=artifacts_removed) from error
