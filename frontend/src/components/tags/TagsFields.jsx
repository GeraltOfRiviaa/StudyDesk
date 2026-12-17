import { useTranslation } from "react-i18next"
import { Field, FieldGroup, FieldLabel, FieldError } from "@/components/ui/field";
import { Controller } from "react-hook-form"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { FieldPopover } from "@/components/ui/field-popover"
import { Input } from "@/components/ui/input"

const swatches = [
    ["Gray", "#6b7280"], ["Red", "#ef4444"], ["Orange", "#f97316"], ["Yellow", "#eab308"],
    ["Green", "#22c55e"], ["Blue", "#3b82f6"], ["Purple", "#a855f7"], ["Pink", "#ec4899"],
]

// Reusable fields for creating and updating tags
export function TagFields({ form, prefix }) {
    const { t } = useTranslation()
    const [colorOpen, setColorOpen] = useState(false)
    return (
        <FieldGroup>
            <Controller
                name="name"
                control={form.control}
                render={({ field, fieldState }) => (
                    <Field data-invalid={fieldState.invalid}>
                        <FieldLabel htmlFor={`${prefix}-name`} className="text-lg">{t("library:name")}</FieldLabel>
                        <Input
                            {...field}
                            id={`${prefix}-name`}
                            placeholder={t("library:tagName")}
                            maxLength={50}
                            aria-invalid={fieldState.invalid}
                        />
                        {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                    </Field>
                )}
            />

            <Controller
                name="color"
                control={form.control}
                render={({ field, fieldState }) => (
                    <Field data-invalid={fieldState.invalid}>
                        <FieldLabel htmlFor={`${prefix}-color`} className="text-lg">{t("library:color")}</FieldLabel>
                        <div className="flex items-center gap-2">
                            <FieldPopover title={t("library:tagColor")} open={colorOpen} onOpenChange={setColorOpen}
                                trigger={<Button type="button" variant="outline" size="icon-sm" aria-label={t("library:pickColor")}>
                                    <span className="size-5 rounded border bg-muted" aria-hidden="true"
                                        style={{ backgroundColor: /^#[0-9a-f]{6}$/i.test(field.value) ? field.value : undefined }} />
                                </Button>}>
                                <div className="grid grid-cols-4 gap-2">
                                    {swatches.map(([name, color]) => (
                                        <Button key={color} type="button" variant="outline" size="icon-sm"
                                            aria-label={`${t(`library:${name.toLowerCase()}`)} ${color}`} aria-pressed={field.value.toLowerCase() === color}
                                            className="aria-pressed:ring-2 aria-pressed:ring-ring"
                                            onClick={() => { field.onChange(color); setColorOpen(false) }}>
                                            <span className="size-5 rounded border" style={{ backgroundColor: color }} aria-hidden="true" />
                                        </Button>
                                    ))}
                                </div>
                            </FieldPopover>
                            <Input
                                {...field}
                                id={`${prefix}-color`}
                                placeholder="#3b82f6"
                                maxLength={7}
                                aria-invalid={fieldState.invalid}
                            />
                        </div>
                        {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                    </Field>
                )}
            />
        </FieldGroup>
    );
}
