import * as z from "zod"
import { FILE_TITLE_LIMIT } from "@/lib/fileSelection"

export const UsernameField = z
    .string()
    .min(3, "auth:usernameMin")
    .max(50, "auth:usernameMax")
    .regex(/^[A-Za-z0-9_.-]+$/, "auth:usernamePattern")

export const PasswordField = z
    .string()
    .min(8, "auth:passwordMin")
    .max(128, "auth:passwordMax")

// Bcrypt limits encoded bytes, so multibyte characters can reach the limit early.
const NewPasswordField = PasswordField.refine(
    value => new TextEncoder().encode(value).length <= 72,
    "auth:passwordBytes",
)

export const EmailField = z.email("auth:invalidEmail").max(254, "auth:emailMax")

export const RegisterSchema = z.object({
    username: UsernameField,
    email: EmailField,
    password: NewPasswordField,
})

export const LoginSchema = z.object({
    username: UsernameField,
    password: PasswordField
})
export const UpdateUserSchema = z.object({
    username: UsernameField.or(z.literal("")),
    email: EmailField.or(z.literal("")),
})

export const ChangePasswordSchema = z.object({
    oldPassword: z.string().min(1, "auth:required"),
    newPassword: NewPasswordField,
    confirmPassword: z.string(),
})
.refine(d => d.newPassword === d.confirmPassword, {
    message: "auth:passwordMismatch",
    path: ["confirmPassword"],
})
.refine(d => d.newPassword !== d.oldPassword, {
    message: "auth:passwordMustDiffer",
    path: ["newPassword"],
})
const NoteContent = z.string().refine(
    value => Array.from(value).length <= 10000,
    "library:noteContentLimit",
)

export const CreateNoteSchema = z.object({
    title: z.string().min(1, "library:itemTitleRequired").max(150, "library:itemTitleLimit"),
    content: NoteContent,
    tags: z.array(z.string())
});
export const UpdateNoteSchema = z.object({
    title: z.string().min(1, "library:itemTitleRequired").max(150, "library:itemTitleLimit"),
    content: NoteContent,
    tags: z.array(z.string())
})

export const CreateFileSchema = z.object({
    title: z.string().trim().min(1, "library:itemTitleRequired").refine(
        title => Array.from(title).length <= FILE_TITLE_LIMIT,
        "library:itemTitleLimit",
    ),
    tags: z.array(z.string()).max(100, "library:bulkTagsLimit"),
})


const TagName = z.string().trim().min(1, "library:itemNameRequired").max(50, "library:tagNameLimit")
const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "library:invalidColor")

export const CreateTagSchema = z.object({
    name: TagName,
    color: HexColor,
});
export const UpdateTagSchema = CreateTagSchema
