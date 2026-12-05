import { useId } from "react"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

export function FormMetadataFields({ register, errors, disabled }) {
    const id = useId()
    const limitError = errors.minutes ?? errors.seconds
    const help = `${id}-time-help`
    const timeError = `${id}-time-error`
    const timeDescription = limitError ? `${help} ${timeError}` : help

    return (
        <>
            <Field data-invalid={!!errors.title}>
                <FieldLabel htmlFor={`${id}-title`} className="text-lg">Title</FieldLabel>
                <Input {...register("title")} id={`${id}-title`} disabled={disabled}
                    aria-invalid={!!errors.title} aria-describedby={errors.title ? `${id}-title-error` : undefined} />
                {errors.title && <FieldError id={`${id}-title-error`} errors={[errors.title]} />}
            </Field>
            <Field data-invalid={!!errors.description}>
                <FieldLabel htmlFor={`${id}-description`} className="text-lg">Description (optional)</FieldLabel>
                <Textarea {...register("description")} id={`${id}-description`} rows={4} disabled={disabled}
                    aria-invalid={!!errors.description} aria-describedby={errors.description ? `${id}-description-error` : undefined} />
                {errors.description && <FieldError id={`${id}-description-error`} errors={[errors.description]} />}
            </Field>
            <fieldset disabled={disabled} className="grid gap-2">
                <legend className="mb-2 text-lg font-medium">Time limit (optional)</legend>
                <div className="grid max-w-xs grid-cols-2 gap-3">
                    <Field data-invalid={!!limitError}>
                        <FieldLabel htmlFor={`${id}-minutes`}>Minutes</FieldLabel>
                        <Input {...register("minutes")} id={`${id}-minutes`} inputMode="numeric"
                            aria-invalid={!!limitError} aria-describedby={timeDescription} />
                    </Field>
                    <Field data-invalid={!!limitError}>
                        <FieldLabel htmlFor={`${id}-seconds`}>Seconds</FieldLabel>
                        <Input {...register("seconds")} id={`${id}-seconds`} inputMode="numeric"
                            aria-invalid={!!limitError} aria-describedby={timeDescription} />
                    </Field>
                </div>
                <FieldDescription id={help}>Leave both fields blank for an untimed form.</FieldDescription>
                {limitError && <FieldError id={timeError} errors={[limitError]} />}
            </fieldset>
        </>
    )
}
