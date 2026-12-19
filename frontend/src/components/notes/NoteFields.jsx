import { useTranslation } from "react-i18next"
import {
    Field,
    FieldLabel,
    FieldError,
} from "@/components/ui/field";

import { Controller } from "react-hook-form"
import { Input } from "@/components/ui/input"
import { lazy, Suspense } from "react"

const MarkdownEditor = lazy(() => import("./MarkdownEditor"))

// Reusable fields for creating and updating notes
export function NoteFields({ control, prefix, onImagePending }) {
    const { t } = useTranslation()

    return (
        <>
            <Controller
                name="title"
                control={control}
                render={({ field, fieldState }) => (
                    <Field data-invalid={fieldState.invalid}>
                        <FieldLabel htmlFor={`${prefix}-title`} className="text-lg">
                            {t("library:title")}
                        </FieldLabel>

                        <Input
                            {...field}
                            id={`${prefix}-title`}
                            placeholder={t("library:noteTitle")}
                            maxLength={150}
                            aria-invalid={fieldState.invalid}
                        />

                        {fieldState.invalid && (
                            <FieldError errors={[fieldState.error]} />
                        )}
                    </Field>
                )}
            />

            <Controller
                name="content"
                control={control}
                render={({ field, fieldState }) => (
                    <Field data-invalid={fieldState.invalid}>
                        <span id={`${prefix}-content-label`} className="text-lg font-medium">
                            {t("library:content")}
                        </span>

                        <Suspense fallback={<p role="status">{t("library:loadingMarkdownEditor")}</p>}>
                            <div data-tour="note-editor">
                                <MarkdownEditor id={`${prefix}-content`} value={field.value} onChange={field.onChange}
                                    onBlur={field.onBlur} invalid={fieldState.invalid} onImagePending={onImagePending} />
                            </div>
                        </Suspense>

                        {fieldState.invalid && (
                            <FieldError errors={[fieldState.error]} />
                        )}
                    </Field>
                )}
            />

        </>
    );
}
