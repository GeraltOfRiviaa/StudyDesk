import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm, Controller } from "react-hook-form"
import { EyeIcon, EyeOffIcon } from "lucide-react"
import { AppearanceControls } from "@/components/AppearanceControls"
import { Button } from "@/components/ui/button"
import { FieldContent, FieldError } from "@/components/ui/field"
import { InputGroup, InputGroupInput } from "@/components/ui/input-group"
import { RegisterSchema } from "../schemas"
import { api } from "@/api/client"
import { apiErrorMessage } from "@/api/errors"
import i18n from "@/i18n"
import { authRateLimitMessage, identityConflictMessage } from "@/api/accountApi"

function Register() {
    const navigate = useNavigate()
    const [showPassword, setShowPassword] = useState(false)

    const form = useForm({
        resolver: zodResolver(RegisterSchema),
        defaultValues: { username: "", email: "", password: "" },
    })

    async function onSubmit(data) {
        try {
            await api("/auth/register", { method: "POST", json: data })
            navigate("/")
        } catch (err) {
            form.setError("root.registration", {
                message: authRateLimitMessage(err) ?? await identityConflictMessage(err)
                    ?? await apiErrorMessage(err, { fallback: i18n.t("errors:registerFailed") }),
            })
        }
    }

    /*Stacked on mobile, label next to input from sm up*/
    const rowClass = "flex flex-col sm:flex-row my-2 gap-3 sm:justify-between"

    return (
        <div className="relative flex min-h-dvh pt-14">
            <div className="absolute top-3 right-3">
                <AppearanceControls />
            </div>
            <form
                onSubmit={form.handleSubmit(onSubmit)}
                className="flex flex-col mx-auto my-auto w-screen px-20 max-w-100 sm:px-0"
            >
                <h1 className="font-bold text-4xl text-center pb-10">Register</h1>

                <Controller
                    name="username"
                    control={form.control}
                    render={({ field, fieldState }) => (
                        <div className={rowClass}>
                            <label htmlFor="register-username" className="font-semibold text-xl">Username</label>
                            <FieldContent className="min-w-0 sm:max-w-70">
                                <InputGroup>
                                    <InputGroupInput
                                        {...field}
                                        id="register-username"
                                        placeholder="SmartBoy"
                                        autoComplete="username"
                                        aria-invalid={fieldState.invalid}
                                        aria-describedby={fieldState.error ? "register-username-error" : undefined}
                                    />
                                </InputGroup>
                                <FieldError id="register-username-error">{fieldState.error?.message}</FieldError>
                            </FieldContent>
                        </div>
                    )}
                />

                <Controller
                    name="email"
                    control={form.control}
                    render={({ field, fieldState }) => (
                        <div className={rowClass}>
                            <label htmlFor="register-email" className="font-semibold text-xl">Email</label>
                            <FieldContent className="min-w-0 sm:max-w-70">
                                <InputGroup>
                                    <InputGroupInput
                                        {...field}
                                        id="register-email"
                                        placeholder="smartboy@example.com"
                                        autoComplete="email"
                                        aria-invalid={fieldState.invalid}
                                        aria-describedby={fieldState.error ? "register-email-error" : undefined}
                                    />
                                </InputGroup>
                                <FieldError id="register-email-error">{fieldState.error?.message}</FieldError>
                            </FieldContent>
                        </div>
                    )}
                />

                <Controller
                    name="password"
                    control={form.control}
                    render={({ field, fieldState }) => (
                        <div className={rowClass}>
                            <label htmlFor="register-password" className="font-semibold text-xl">Password</label>
                            <FieldContent className="min-w-0 sm:max-w-70">
                                <InputGroup>
                                    <InputGroupInput
                                        {...field}
                                        id="register-password"
                                        placeholder="verySecretPassword"
                                        type={showPassword ? "text" : "password"}
                                        autoComplete="new-password"
                                        aria-invalid={fieldState.invalid}
                                        aria-describedby={fieldState.error ? "register-password-error" : undefined}
                                    />
                                    {/*type="button" so it doesn't submit the form*/}
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="absolute right-0 h-full px-3"
                                        onClick={() => setShowPassword(!showPassword)}
                                    >
                                        {showPassword ? <EyeOffIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
                                    </Button>
                                </InputGroup>
                                <FieldError id="register-password-error">{fieldState.error?.message}</FieldError>
                            </FieldContent>
                        </div>
                    )}
                />

                <FieldError className="mt-2">{form.formState.errors.root?.registration?.message}</FieldError>
                <div className="flex flex-row justify-between mt-4">
                    <Button type="submit" variant="default" size="sm" className="rounded-md">
                        Register
                    </Button>
                    <Button type="button" variant="secondary" size="sm" className="rounded-md" onClick={() => navigate("/")}>
                        Login
                    </Button>
                </div>
            </form>
        </div>
    )
}

export { Register }
