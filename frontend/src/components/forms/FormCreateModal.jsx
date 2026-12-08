import { useLayoutEffect, useRef, useState } from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { FormMetadataFields } from "@/components/forms/FormMetadataFields"
import { ItemModalFooter } from "@/components/items/shared/ItemModalFooter"
import { ItemModalHeader } from "@/components/items/shared/ItemModalHeader"
import { ItemModalLayout } from "@/components/items/shared/ItemModalLayout"
import { ItemRelationsFields } from "@/components/items/shared/ItemRelationsFields"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { useItemModal } from "@/context/ItemsModalContext"
import { definiteCreateFailure, useFormCreation } from "@/hooks/useFormManagement"
import { formDefaults, formMetadata, FormMetadataSchema } from "@/lib/formMetadata"
import { toast } from "@/lib/toast"

export function FormCreateModal({ onClose, initialTagIds = [] }) {
    const { openItem, registerNavigationGuard } = useItemModal()
    const { signal, isWorking, creating, create } = useFormCreation()
    const allowClose = useRef(false)
    const creationUnconfirmed = useRef(false)
    const [uncertain, setUncertain] = useState(false)
    const { register, control, handleSubmit, getValues, formState: { errors, isDirty } } = useForm({
        defaultValues: formDefaults({ tags: initialTagIds }),
        resolver: zodResolver(FormMetadataSchema),
    })

    useLayoutEffect(() => registerNavigationGuard(() =>
        !isWorking() && (allowClose.current || !isDirty || window.confirm("Discard this form draft?"))
    ), [registerNavigationGuard, isWorking, isDirty])

    async function onSubmit(fields) {
        if (creationUnconfirmed.current || signal.aborted || isWorking()) return
        const links = getValues("links")
        try {
            const result = await create({ metadata: formMetadata(fields), links })
            if (!result || signal.aborted) return
            allowClose.current = true
            if (!result.linksSaved) {
                toast.add({ title: "Form created, but some links may not have been saved", type: "error" })
                openItem("form", result.id, "update", { linkDraft: links })
                return
            }
            toast.add({ title: "Form created", type: "success" })
            onClose()
        } catch (error) {
            if (signal.aborted) return
            if (definiteCreateFailure(error)) {
                toast.add({
                    title: "Could not create form",
                    description: "Review the form details and selected tags, then try again.",
                    type: "error",
                })
            } else {
                // Without a confirmed ID, another POST could create a second form.
                creationUnconfirmed.current = true
                setUncertain(true)
                toast.add({ title: "Could not confirm form creation", type: "error" })
            }
        }
    }

    return (
        <form noValidate onSubmit={event => handleSubmit(onSubmit)(event)} className="flex min-h-0 flex-1 flex-col" aria-busy={creating}>
            <ItemModalLayout
                header={<ItemModalHeader title="Create Form" />}
                footer={<ItemModalFooter
                    submitLabel={creating ? "Creating…" : "Create"}
                    submitDisabled={creating || uncertain}
                    actions={<Button type="button" size="sm" variant="outline" onClick={onClose} disabled={creating}>Cancel</Button>}
                />}
            >
                <FieldGroup>
                    {uncertain && (
                        <div className="space-y-2">
                            <p role="alert" className="text-sm">Check the Library for this form before creating another one.</p>
                            <Button type="button" size="sm" variant="outline" onClick={() => {
                                allowClose.current = true
                                onClose()
                            }}>Back to Library</Button>
                        </div>
                    )}
                    <FormMetadataFields register={register} errors={errors} disabled={creating || uncertain} />
                    <ItemRelationsFields control={control} disabled={creating || uncertain} />
                </FieldGroup>
            </ItemModalLayout>
        </form>
    )
}
