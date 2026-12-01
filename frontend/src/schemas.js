import * as z from "zod"
import { FILE_TITLE_LIMIT } from "@/lib/fileSelection"

export const UsernameField = z
    .string()
    .min(3, "Username must be at least 3 characters.")
    .max(50, "Username must be at most 50 characters.")
    .regex(/^[A-Za-z0-9_.-]+$/, "Only letters, numbers, underscores, dots and hyphens.")

export const PasswordField = z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(128, "Password must be at most 128 characters.")

// Bcrypt limits encoded bytes, so multibyte characters can reach the limit early.
const NewPasswordField = PasswordField.refine(
    value => new TextEncoder().encode(value).length <= 72,
    "Password must be at most 72 UTF-8 bytes.",
)

export const EmailField = z.email("Enter a valid email address.").max(254)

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
    oldPassword: z.string().min(1, "Required"),
    newPassword: NewPasswordField,
    confirmPassword: z.string(),
})
.refine(d => d.newPassword === d.confirmPassword, {
    message: "Passwords don't match",
    path: ["confirmPassword"],
})
.refine(d => d.newPassword !== d.oldPassword, {
    message: "New password must be different",
    path: ["newPassword"],
})
const NoteContent = z.string().refine(
    value => Array.from(value).length <= 10000,
    "Content must be at most 10,000 characters.",
)

export const CreateNoteSchema = z.object({
    title: z.string().min(1, "Title is required").max(150, "Maximum 150 characters"),
    content: NoteContent,
    tags: z.array(z.string())
});
export const UpdateNoteSchema = z.object({
    title: z.string().min(1, "Title is required").max(150),
    content: NoteContent,
    tags: z.array(z.string())
})

export const CreateFileSchema = z.object({
    title: z.string().trim().min(1, "Title is required").refine(
        title => Array.from(title).length <= FILE_TITLE_LIMIT,
        "Maximum 150 characters",
    ),
    tags: z.array(z.string()).max(100, "Select up to 100 tags."),
})


const TagName = z.string().trim().min(1, "Name is required").max(50, "Maximum 50 characters")
const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Invalid color")

export const CreateTagSchema = z.object({
    name: TagName,
    color: HexColor,
});
export const UpdateTagSchema = CreateTagSchema
