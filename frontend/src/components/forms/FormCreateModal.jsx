import { useTranslation } from "react-i18next"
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
import { reportTourAction } from "@/onboarding/tourActions"

export function FormCreateModal({ onClose, initialTagIds = [] }) {
    const { t } = useTranslation()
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
        !isWorking() && (allowClose.current || !isDirty || window.confirm(t("forms:discardDraft")))
    ), [registerNavigationGuard, isWorking, isDirty, t])

    async function onSubmit(fields) {
        if (creationUnconfirmed.current || signal.aborted || isWorking()) return
        const links = getValues("links")
        try {
            const result = await create({ metadata: formMetadata(fields), links })
            if (!result || signal.aborted) return
            allowClose.current = true
            if (!result.linksSaved) {
                toast.add({ title: t("forms:createLinksFailed"), type: "error" })
                openItem("form", result.id, "update", { linkDraft: links })
                return
            }
            toast.add({ title: t("forms:created"), type: "success" })
            reportTourAction("form-created", { id: result.id, title: fields.title })
            onClose()
        } catch (error) {
            if (signal.aborted) return
            if (definiteCreateFailure(error)) {
                toast.add({
                    title: t("forms:createFailed"),
                    description: t("forms:reviewFields"),
                    type: "error",
                })
            } else {
                // Without a confirmed ID, another POST could create a second form.
                creationUnconfirmed.current = true
                setUncertain(true)
                toast.add({ title: t("forms:createUnconfirmed"), type: "error" })
            }
        }
    }

    return (
        <form data-tour="form-create" noValidate onSubmit={event => handleSubmit(onSubmit)(event)} className="flex min-h-0 flex-1 flex-col" aria-busy={creating}>
            <ItemModalLayout
                header={<ItemModalHeader title={t("forms:createForm")} />}
                footer={<ItemModalFooter
                    submitLabel={creating ? t("forms:creating") : t("shared:create")}
                    submitDisabled={creating || uncertain}
                    actions={<Button type="button" size="sm" variant="outline" onClick={onClose} disabled={creating}>{t("shared:cancel")}</Button>}
                />}
            >
                <FieldGroup>
                    {uncertain && (
                        <div className="space-y-2">
                            <p role="alert" className="text-sm">{t("forms:checkLibrary")}</p>
                            <Button type="button" size="sm" variant="outline" onClick={() => {
                                allowClose.current = true
                                onClose()
                            }}>{t("forms:backLibrary")}</Button>
                        </div>
                    )}
                    <FormMetadataFields register={register} errors={errors} disabled={creating || uncertain} />
                    <ItemRelationsFields control={control} disabled={creating || uncertain} />
                </FieldGroup>
            </ItemModalLayout>
        </form>
    )
}
