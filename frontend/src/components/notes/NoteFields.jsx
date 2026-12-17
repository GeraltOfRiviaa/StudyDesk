import { useTranslation } from "react-i18next"
import {
    Field,
    FieldLabel,
    FieldError,
} from "@/components/ui/field";

import { Controller } from "react-hook-form"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

// Reusable fields for creating and updating notes
export function NoteFields({ control, prefix }) {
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
                        <FieldLabel htmlFor={`${prefix}-content`} className="text-lg">
                            {t("library:content")}
                        </FieldLabel>

                        <Textarea
                            {...field}
                            id={`${prefix}-content`}
                            placeholder={t("library:notePlaceholder")}
                            className="min-h-40 resize-y"
                            aria-invalid={fieldState.invalid}
                        />

                        {fieldState.invalid && (
                            <FieldError errors={[fieldState.error]} />
                        )}
                    </Field>
                )}
            />

        </>
    );
}
