import { useTranslation } from "react-i18next"
import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm, Controller } from "react-hook-form"
import { EyeIcon, EyeOffIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupInput } from "@/components/ui/input-group"
import { toast } from "@/lib/toast"
import { ChangePasswordSchema } from "@/schemas"
import { api } from "@/api/client"
import { apiErrorMessage } from "@/api/errors"
import { authRateLimitMessage } from "@/api/accountApi"
import { useUser } from "@/context/AuthContext"

const FIELDS = [
    { name: "oldPassword", label: "auth:currentPassword", autoComplete: "current-password" },
    { name: "newPassword", label: "auth:newPassword", autoComplete: "new-password" },
    { name: "confirmPassword", label: "auth:confirmPassword", autoComplete: "new-password" },
]

function ChangePassword() {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { session } = useUser()
    const [showPassword, setShowPassword] = useState(false)


    const form = useForm({
        resolver: zodResolver(ChangePasswordSchema),
        defaultValues: { oldPassword: "", newPassword: "", confirmPassword: "" },
    })

    async function onSubmit(data) {
        if (session.signal.aborted) return
        try {
            await api("/auth/user/password", {
                method: "PATCH",
                json: { old_password: data.oldPassword, new_password: data.newPassword },
                signal: session.signal,
            })
            if (session.signal.aborted) return
            toast.add({ title: t("auth:passwordChanged"), type: "success" })
            navigate("/settings")
        } catch (err) {
            const description = authRateLimitMessage(err) ?? await apiErrorMessage(err)
            if (session.signal.aborted) return
            toast.add({
                title: t("auth:passwordChangeFailed"),
                description,
                type: "error",
            })
        }
    }

    return (
        <form
            onSubmit={form.handleSubmit(onSubmit)}
            className="flex flex-col px-4 py-6 max-w-100 lg:max-w-150 mx-auto"
        >
            {FIELDS.map(({ name, label, autoComplete }) => (
                <Controller
                    key={name}
                    name={name}
                    control={form.control}
                    render={({ field, fieldState }) => (
                        <div className="flex flex-col my-2 gap-3 justify-between">
                            <p className="font-semibold text-xl">{t(label)}</p>
                            <InputGroup>
                                <InputGroupInput
                                    {...field}
                                    placeholder="..."
                                    type={showPassword ? "text" : "password"}
                                    autoComplete={autoComplete}
                                    aria-invalid={fieldState.invalid}
                                />
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="absolute right-0 h-full px-3"
                                    aria-label={t(showPassword ? "auth:hidePassword" : "auth:showPassword")}
                                        onClick={() => setShowPassword(!showPassword)}
                                >
                                    {showPassword ? <EyeOffIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
                                </Button>
                            </InputGroup>
                            {fieldState.invalid && (
                                <p className="text-sm text-destructive">{fieldState.error?.message && t(fieldState.error.message)}</p>
                            )}
                        </div>
                    )}
                />
            ))}

            <div className="flex flex-row justify-between mt-4">
                <Button type="submit" variant="default" size="sm" className="rounded-md">{t("shared:save")}</Button>
                <Button type="button" variant="outline" size="sm" className="rounded-md" onClick={() => navigate("/settings")}>
                    {t("shared:cancel")}
                </Button>
            </div>
        </form>
    )
}

export { ChangePassword }
