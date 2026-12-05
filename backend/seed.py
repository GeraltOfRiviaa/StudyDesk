"""StudyDesk demo data. Run only against the local Docker development database."""
import argparse
import asyncio
import json
import os
import random
from datetime import datetime, time, timedelta, timezone
from io import BytesIO
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from bson import ObjectId

USERNAME = 'studydesk-demo'
EMAIL = 'studydesk-demo@example.com'
PASSWORD = 'StudyDeskDemo123!'
MARKER = 'studydesk-seed-v1'
LOOPBACK_HOSTS = {'localhost', '127.0.0.1', '::1'}

# Each subject has four notes, with a short useful summary.
SUBJECTS = {
    'Networking': ('#2563EB', [
        ('OSI Model', 'Seven layers describe how data moves between applications and physical media.'),
        ('TCP vs UDP', 'TCP provides reliable ordered delivery; UDP sends independent datagrams.'),
        ('IP Addressing', 'An IP address identifies an interface; a subnet mask defines its network prefix.'),
        ('DNS and DHCP', 'DNS resolves names; DHCP assigns network configuration.')]),
    'Python': ('#16A34A', [
        ('Python Lists', 'Lists are mutable sequences. Use append to add an element.'),
        ('Python Functions', 'Functions group reusable behavior and can return values.'),
        ('Exception Handling', 'Use try and except to handle expected errors.'),
        ('Async Python', 'Await suspends a coroutine while an asynchronous operation completes.')]),
    'Databases': ('#9333EA', [
        ('SQL Basics', 'SELECT reads rows; WHERE filters them.'),
        ('MongoDB Documents', 'MongoDB stores BSON documents in collections.'),
        ('Database Indexes', 'Indexes speed up suitable queries but increase write and storage costs.'),
        ('Database Relationships', 'References connect records; embedded documents keep related data together.')]),
    'Web Development': ('#EA580C', [
        ('React State', 'State stores values that affect rendering.'),
        ('REST API', 'HTTP methods express operations on resources.'),
        ('HTTP Status Codes', '200 means success, 404 means not found, and 500 means server error.'),
        ('CSS Flexbox', 'Flexbox arranges items along a main axis and a cross axis.')]),
    'Mathematics': ('#0891B2', [
        ('Linear Equations', 'Isolate the unknown by applying the same operation to both sides.'),
        ('Quadratic Functions', 'A quadratic function has a parabolic graph.'),
        ('Probability Basics', 'Probability ranges from zero to one.'),
        ('Binary Numbers', 'Binary represents values using powers of two.')]),
    'Operating Systems': ('#DC2626', [
        ('Processes and Threads', 'Processes own resources; threads execute within a process.'),
        ('Virtual Memory', 'Virtual addresses are mapped to physical memory or other backing storage.'),
        ('Linux Commands', 'Use pwd, ls and cd to navigate a shell.'),
        ('File Permissions', 'Read, write and execute permissions control access.')]),
    'Cybersecurity': ('#BE185D', [
        ('Password Hashing', 'A salted password hash helps protect stored credentials.'),
        ('HTTPS', 'TLS protects HTTP traffic in transit.'),
        ('Authentication vs Authorization', 'Authentication identifies a user; authorization checks permissions.'),
        ('Phishing Awareness', 'Verify unexpected requests before opening links or sharing information.')]),
    'Git': ('#B45309', [
        ('Git Basics', 'Commits record snapshots of tracked files.'),
        ('Git Branches', 'Branches are movable references to commits.'),
        ('Merge Conflicts', 'Resolve incompatible edits before completing a merge.'),
        ('Git Remote Repositories', 'Fetch downloads remote references; push uploads local commits.')]),
    'Exam Prep': ('#475569', [
        ('Networking Revision', 'Review addressing, routing, protocols and the OSI model.'),
        ('Programming Revision', 'Practice loops, functions and basic data structures.'),
        ('Database Revision', 'Practice queries, indexes and data modeling.'),
        ('Mock Exam Checklist', 'Prepare materials and practice explaining concepts aloud.')]),
    'School Projects': ('#0D9488', [
        ('StudyDesk Architecture', 'React communicates with FastAPI, which accesses MongoDB.'),
        ('Library Filters', 'Test filtering by type, title and tags.'),
        ('Demo Presentation', 'Show note editing, Markdown, tags and related items.'),
        ('Project Testing', 'Check normal usage, empty states and invalid input.')]),
}

# A search for "Study" spans more than one 30-tag page.
STUDY_TAGS = (
    'Study Active Recall', 'Study Brainstorming', 'Study Checklists',
    'Study Concept Maps', 'Study Cornell Notes', 'Study Definitions',
    'Study Diagrams', 'Study Discussion', 'Study Essays', 'Study Examples',
    'Study Exams', 'Study Flashcards', 'Study Formulas', 'Study Group Review',
    'Study Key Terms', 'Study Lab Notes', 'Study Lecture Notes',
    'Study Long Answers', 'Study Mistake Log', 'Study Mock Tests',
    'Study Objectives', 'Study Outlines', 'Study Practice Problems',
    'Study Projects', 'Study Quick Review', 'Study Reading',
    'Study Research', 'Study Revision Plan', 'Study Short Answers',
    'Study Spaced Repetition', 'Study Summaries', 'Study Timed Practice',
    'Study Weekly Review', 'Study Worked Examples', 'Study Writing',
)
REVIEW_NOTE_COUNT = 24

rng = random.Random(42)


def timestamps(now):
    created = now - timedelta(days=rng.randint(2, 120), hours=rng.randint(0, 23))
    updated = created + (now - created) * rng.random()
    return {'created_at': created, 'updated_at': updated}


async def seed_user(db, hash_password, now, create=True):
    existing = await db.users.find_one({'$or': [{'username': USERNAME}, {'email': EMAIL}]})
    if existing:
        if existing.get('seed_marker') != MARKER or existing.get('username') != USERNAME or existing.get('email') != EMAIL:
            raise SystemExit('Demo username/email already belongs to another account. No data changed.')
        return existing['_id'], False
    if not create:
        return None, False
    from models.users import UserCreate
    user = UserCreate(username=USERNAME, email=EMAIL, password=PASSWORD)
    result = await db.users.insert_one({
        'username': user.username, 'email': user.email, 'password_hash': await hash_password(user.password),
        'seed_marker': MARKER, 'created_at': now, 'updated_at': now,
    })
    return result.inserted_id, True


async def seed_tags(db, uid, now):
    from models.tag import TagCreate
    colors = [color for color, _ in SUBJECTS.values()]
    palette = {name: color for name, (color, _) in SUBJECTS.items()}
    palette.update({name: colors[index % len(colors)] for index, name in enumerate(STUDY_TAGS)})
    docs = [{'_id': ObjectId(), 'user_id': uid, **TagCreate(name=name, color=color).model_dump(),
             **timestamps(now)}
            for name, color in palette.items()]
    await db.tags.insert_many(docs)
    return {doc['name']: doc['_id'] for doc in docs}


async def seed_notes(db, uid, tags, now):
    from models.note import NoteCreate
    docs = []

    def add_note(title, summary, names):
        content = f'# {title}\n\n{summary}\n\n## Revision checklist\n\n- [x] Read the summary\n- [ ] Explain it in my own words\n- [ ] Try a practical example\n\n**Study tip:** Review this topic before the next lesson.'
        note = NoteCreate(title=title, content=content, tags=[str(tags[name]) for name in names])
        docs.append({'_id': ObjectId(), 'user_id': uid, 'title': note.title,
                     'content': note.content, 'tags': [ObjectId(t) for t in note.tags],
                     **timestamps(now)})

    for subject, (_, topics) in SUBJECTS.items():
        for index, (title, summary) in enumerate(topics):
            names = [subject]
            if index == 1 and subject != 'Exam Prep':
                names.append('Exam Prep')
            if index == 2:
                names += rng.sample([name for name in SUBJECTS if name != subject], 2)
            if index == 3 and subject in ('Git', 'Mathematics'):
                names = []  # Exercise the untagged filter.
            add_note(title, summary, names)

    # Keep the original subject notes first for the existing link fixtures.
    topics = [(subject, title, summary) for subject, (_, entries) in SUBJECTS.items() for title, summary in entries]
    for index, ((subject, title, summary), tag) in enumerate(zip(topics, STUDY_TAGS[-REVIEW_NOTE_COUNT:]), start=1):
        add_note(f'Study review {index:02d}: {title}', summary, [subject, tag])
    await db.notes.insert_many(docs)
    return docs


async def seed_request(client, method, path, **options):
    response = await client.request(method, path, **options)
    if not response.is_success:
        raise SystemExit(f'Seed stopped at {method} {path} (HTTP {response.status_code}). '
                         'Retry with --reset to rebuild the demo workspace or --clear to empty it.')
    return response.json()


def study_sheet(title, lines, image_format):
    from PIL import Image, ImageDraw, ImageFont

    with Image.new('RGB', (840, 420), '#F8FAFC') as sheet:
        draw = ImageDraw.Draw(sheet)
        draw.rectangle((0, 0, 840, 100), fill='#1E3A5F')
        draw.text((36, 34), title, fill='white', font=ImageFont.load_default(size=30))
        for index, line in enumerate(lines):
            draw.text((36, 140 + 54 * index), line, fill='#172554', font=ImageFont.load_default(size=20))
        with BytesIO() as output:
            sheet.save(output, format=image_format)
            return output.getvalue()


async def seed_files(client, tags):
    from models.types import MimeTypesEnum

    fixtures = (
        ('Networking', 'OSI Layer Reference', 'osi-layer-reference.png', MimeTypesEnum.png, 'PNG', (
            '7 Application  |  6 Presentation  |  5 Session',
            '4 Transport  |  3 Network  |  2 Data Link',
            '1 Physical',
        )),
        ('Python', 'Python Practice Checklist', 'python-practice-checklist.pdf', MimeTypesEnum.pdf, 'PDF', (
            'Write a function that counts repeated values in a list.',
            'Test an empty list and a list with duplicate entries.',
            'Explain how you would handle invalid input.',
        )),
        ('Databases', 'SQL Query Order', 'sql-query-order.jpg', MimeTypesEnum.jpeg, 'JPEG', (
            'FROM and JOIN choose the source rows.',
            'WHERE filters rows before grouping.',
            'SELECT returns columns. ORDER BY sorts the results.',
        )),
    )
    files = {}
    for subject, title, filename, mime_type, image_format, lines in fixtures:
        file = await seed_request(client, 'POST', '/files/',
                                  data={'metadata': json.dumps({'title': title, 'tags': [str(tags[subject])]})},
                                  files={'file': (filename, study_sheet(title, lines, image_format), mime_type.value)})
        files[subject] = file['id']
    return files


async def seed_forms(client, tags):
    from models.types import QuestionInputTypeEnum

    fixtures = (
        ('Networking', 'Networking Practice Quiz', 300, (
            ('Which OSI layer handles IP routing?', QuestionInputTypeEnum.single_choice,
             ('Network', 'Transport', 'Physical'), [1]),
            ('Which are transport-layer protocols?', QuestionInputTypeEnum.multiple_choice,
             ('TCP', 'UDP', 'DNS'), [1, 2]),
            ('DHCP can assign an IP address automatically.', QuestionInputTypeEnum.true_false,
             ('True', 'False'), [1]),
        )),
        ('Python', 'Python Fundamentals Check', None, (
            ('Which method adds one item to the end of a list?', QuestionInputTypeEnum.single_choice,
             ('append', 'pop', 'sort'), [1]),
            ('Which keywords are used to handle exceptions?', QuestionInputTypeEnum.multiple_choice,
             ('try', 'except', 'class'), [1, 2]),
            ('A Python list is immutable.', QuestionInputTypeEnum.true_false, ('True', 'False'), [2]),
        )),
    )
    forms = {}
    for subject, title, time_limit, questions in fixtures:
        result = await seed_request(client, 'POST', '/forms/', json={
            'title': title, 'description': f'Practice key concepts from the {subject} notes.',
            'time_to_finish': time_limit, 'tags': [str(tags[subject]), str(tags['Exam Prep'])],
        })
        form_id = result['inserted_id']
        form = await seed_request(client, 'GET', f'/forms/{form_id}')
        await seed_request(client, 'PUT', f'/forms/{form_id}/questions', json={
            'expected_questions_version': form['questions_version'],
            'questions': [
                {'id': index, 'title': prompt, 'input_type': kind.value, 'correct_options': correct,
                 'options': [{'id': option_id, 'answer': answer} for option_id, answer in enumerate(answers, 1)]}
                for index, (prompt, kind, answers, correct) in enumerate(questions, 1)
            ],
        })
        forms[subject] = form_id
    return forms


async def seed_events(client, tags, now):
    zone = ZoneInfo('Europe/Prague')
    tomorrow = now.astimezone(zone).date() + timedelta(days=1)
    tuesday = tomorrow + timedelta(days=(1 - tomorrow.weekday()) % 7)
    fixtures = {
        'Networking': {
            'title': 'Networking Study Group', 'description': 'Review the OSI model before taking the practice quiz.',
            'start_time': datetime.combine(tuesday, time(16), zone).isoformat(),
            'duration_minutes': 90, 'reminders': [15, 1440],
            'repetition': {'repetition_type': 'weekly', 'target_day': ['tu', 'th'],
                           'until': (tuesday + timedelta(weeks=4, days=2)).isoformat()},
            'exceptions': [(tuesday + timedelta(days=2)).isoformat()],
        },
        'Python': {
            'title': 'Python Practice Deadline', 'description': 'Finish the practice checklist and take the quiz.',
            'start_time': (now + timedelta(minutes=20)).isoformat(), 'duration_minutes': None,
            'reminders': [0, 30],
        },
        'Databases': {
            'title': 'SQL Review Session', 'description': 'Walk through SQL examples with the query order reference.',
            'start_time': datetime.combine(tomorrow, time(14), zone).isoformat(),
            'duration_minutes': 45, 'reminders': [30],
            'repetition': {'repetition_type': 'monthly'},
        },
    }
    events = {}
    for subject, fields in fixtures.items():
        result = await seed_request(client, 'POST', '/events/', json={
            **fields, 'timezone': zone.key, 'tags': [str(tags[subject])],
        })
        events[subject] = result['inserted_id']
    return events


async def seed_links(db, uid, notes, files, forms, events, now):
    from core.links import normalize_link
    from models.link import LinkBase
    from models.types import TypesEnum

    docs = []

    def add_link(first_type, first_id, second_type, second_id):
        link = LinkBase(item_a_type=first_type, item_a_id=str(first_id),
                        item_b_type=second_type, item_b_id=str(second_id))
        docs.append({'user_id': uid, **normalize_link(link), 'created_at': now})

    # Keep the original note links and connect each new item to material for its subject.
    for subject_index, subject in enumerate(SUBJECTS):
        start = subject_index * 4
        for index in range(start, start + 3):
            add_link(TypesEnum.note, notes[index]['_id'], TypesEnum.note, notes[index + 1]['_id'])
        for item_type, items in ((TypesEnum.file, files), (TypesEnum.form, forms), (TypesEnum.event, events)):
            if subject in items:
                add_link(TypesEnum.note, notes[start]['_id'], item_type, items[subject])
        if subject in forms and subject in files:
            add_link(TypesEnum.form, forms[subject], TypesEnum.file, files[subject])
        if subject in events and subject in files:
            add_link(TypesEnum.event, events[subject], TypesEnum.file, files[subject])
        if subject in events and subject in forms:
            add_link(TypesEnum.event, events[subject], TypesEnum.form, forms[subject])
    await db.links.insert_many(docs)
    return len(docs)


async def clear_demo_data(db, uid, client):
    from core.collections import FORM_ATTEMPTS_COLLECTION, ITEM_COLLECTIONS
    from models.types import TypesEnum

    owned = {'user_id': uid}
    # Delete Files first so an unfinished upload stops the reset before other item types are removed.
    for item_type in (TypesEnum.file, TypesEnum.note, TypesEnum.form, TypesEnum.event):
        collection = db[ITEM_COLLECTIONS[item_type]]
        removed = 0
        while batch := await collection.find(owned, {'_id': 1}).limit(100).to_list(length=100):
            result = await seed_request(client, 'POST', '/bulk/delete', json={
                'items': [{'type': item_type.value, 'id': str(item['_id'])} for item in batch],
            })
            if result['skipped'] and await collection.find_one({**owned, '_id': {'$in': [item['_id'] for item in batch]}}):
                raise SystemExit(f'Some demo {collection.name} are still present. '
                                 'Wait for any pending File recovery, then retry.')
            removed += result['deleted']
        if removed:
            print(f'Removed {removed} from {collection.name}')

    for collection in ('links', 'containers', 'form_responses', FORM_ATTEMPTS_COLLECTION, 'tags'):
        result = await db[collection].delete_many(owned)
        if result.deleted_count:
            print(f'Removed {result.deleted_count} from {collection}')


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--reset', action='store_true', help='Replace the demo workspace data.')
    modes.add_argument('--clear', action='store_true', help='Empty the demo workspace; retain its login.')
    parser.add_argument('--dev', action='store_true', required=True, help='Confirm this is a development database.')
    parser.add_argument('--api-url', default='http://127.0.0.1:80', help='Local API URL (defaults to the Docker API port).')
    args = parser.parse_args()
    url = urlsplit(os.environ.get('MONGO_URL', ''))
    if url.scheme != 'mongodb' or url.hostname not in LOOPBACK_HOSTS | {'mongodb'} or ',' in url.netloc:
        raise SystemExit('Refusing to seed a non-local MongoDB connection.')
    api_url = urlsplit(args.api_url)
    if (api_url.scheme not in {'http', 'https'} or api_url.hostname not in LOOPBACK_HOSTS or
            api_url.username is not None or api_url.path not in {'', '/'} or api_url.query or api_url.fragment):
        raise SystemExit('Refusing to use a non-local or invalid API URL.')

    from httpx import AsyncClient, RequestError
    from core.auth_config import CSRF_REQUEST_HEADER
    from database import db
    from core.security import hash_password

    try:
        await db.command('ping')
        now = datetime.now(timezone.utc)
        uid, created = await seed_user(db, hash_password, now, create=not args.clear)
        if uid is None:
            print('No demo account found.')
            return
        if not created and not (args.reset or args.clear):
            print('Demo account already exists. Use --reset to regenerate its workspace.')
            return
        password = PASSWORD if created else os.getenv('STUDYDESK_DEMO_PASSWORD', PASSWORD)
        async with AsyncClient(base_url=args.api_url, headers={CSRF_REQUEST_HEADER: '1'},
                               timeout=30, trust_env=False) as client:
            login = await client.post('/auth/login', data={'username': USERNAME, 'password': password})
            if not login.is_success:
                raise SystemExit(f'Demo login failed (HTTP {login.status_code}). '
                                 'If the demo password was changed, set STUDYDESK_DEMO_PASSWORD.')
            owner = await seed_request(client, 'GET', '/auth/user')
            # Confirm the API points at the same demo account before uploading or deleting data.
            if owner['id'] != str(uid):
                raise SystemExit('The API and MongoDB connection identify different demo accounts. Check --api-url and MONGO_URL.')
            if not created:
                await clear_demo_data(db, uid, client)
            if args.clear:
                print('Demo workspace cleared; login retained.')
                return
            tags = await seed_tags(db, uid, now)
            notes = await seed_notes(db, uid, tags, now)
            files = await seed_files(client, tags)
            forms = await seed_forms(client, tags)
            events = await seed_events(client, tags, now)
            links = await seed_links(db, uid, notes, files, forms, events, now)
        print(f'Seeded {len(tags)} tags, {len(notes)} notes, {len(files)} files, {len(forms)} forms, '
              f'{len(events)} events and {links} links.')
        print(f'Username: {USERNAME}')
        if password == PASSWORD:
            print(f'Password: {PASSWORD}')
    except RequestError:
        retry = '--clear' if args.clear else '--reset'
        raise SystemExit(f'Could not reach the local API. Check that it is running, then retry with {retry}.') from None
    finally:
        await db.client.close()


if __name__ == '__main__':
    asyncio.run(main())
