import { useLayoutEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm, Controller } from "react-hook-form"
import { EyeIcon, EyeOffIcon } from "lucide-react"
import { AppearanceControls } from "@/components/AppearanceControls"
import { Button } from "@/components/ui/button"
import { FieldContent, FieldError } from "@/components/ui/field"
import { InputGroup, InputGroupInput } from "@/components/ui/input-group"
import { LoginSchema } from "../schemas"
import { useUser } from "@/context/AuthContext"
import { apiErrorMessage } from "@/api/errors"
import i18n from "@/i18n"
import { authRateLimitMessage } from "@/api/accountApi"

function Login() {
    const { signIn, refreshUser } = useUser()
    const navigate = useNavigate()
    const { state } = useLocation()
    const [showPassword, setShowPassword] = useState(false)
    const [verifyAgain, setVerifyAgain] = useState(false)
    const [verifying, setVerifying] = useState(false)
    const mounted = useRef(false)
    useLayoutEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
    }, [])

    const form = useForm({
        resolver: zodResolver(LoginSchema),
        defaultValues: { username: "", password: "" },
    })

    async function onSubmit(data) {
        setVerifyAgain(false)
        try {
            handleVerification(await signIn(data))
        } catch (error) {
            const message = authRateLimitMessage(error) ?? await apiErrorMessage(error, {
                fallback: i18n.t(error?.status === 401 ? "errors:api.login_failed" : "errors:loginFailed"),
            })
            if (mounted.current) form.setError("root.signIn", { message })
        }
    }

    function handleVerification(outcome) {
        if (!mounted.current) return
        if (outcome === "verified") navigate("/")
        if (outcome === "unavailable") setVerifyAgain(true)
        if (outcome === "expired") {
            setVerifyAgain(false)
            form.setError("root.signIn", { message: "Session expired. Sign in again." })
        }
    }

    async function retryVerification() {
        setVerifying(true)
        try {
            handleVerification(await refreshUser())
        } finally {
            if (mounted.current) setVerifying(false)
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
                onSubmit={event => form.handleSubmit(onSubmit)(event)}
                className="flex flex-col mx-auto my-auto w-screen px-20 max-w-100 sm:px-0 lg:max-w-80"
            >
                <h1 className="font-bold text-4xl text-center py-10">Login</h1>
                {state?.accountDeleted && (
                    <p role="status" className="mb-3 text-center text-sm">Account deleted.</p>
                )}

                <Controller
                    name="username"
                    control={form.control}
                    render={({ field, fieldState }) => (
                        <div className={rowClass}>
                            <label htmlFor="login-username" className="font-semibold text-xl">Username</label>
                            <FieldContent className="min-w-0 sm:max-w-70">
                                <InputGroup>
                                    <InputGroupInput
                                        {...field}
                                        id="login-username"
                                        placeholder="SmartBoy"
                                        autoComplete="username"
                                        aria-invalid={fieldState.invalid}
                                        aria-describedby={fieldState.error ? "login-username-error" : undefined}
                                    />
                                </InputGroup>
                                <FieldError id="login-username-error">{fieldState.error?.message}</FieldError>
                            </FieldContent>
                        </div>
                    )}
                />

                <Controller
                    name="password"
                    control={form.control}
                    render={({ field, fieldState }) => (
                        <div className={rowClass}>
                            <label htmlFor="login-password" className="font-semibold text-xl">Password</label>
                            <FieldContent className="min-w-0 sm:max-w-70">
                                <InputGroup>
                                    <InputGroupInput
                                        {...field}
                                        id="login-password"
                                        placeholder="..."
                                        type={showPassword ? "text" : "password"}
                                        autoComplete="current-password"
                                        aria-invalid={fieldState.invalid}
                                        aria-describedby={fieldState.error ? "login-password-error" : undefined}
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
                                <FieldError id="login-password-error">{fieldState.error?.message}</FieldError>
                            </FieldContent>
                        </div>
                    )}
                />

                <FieldError className="mt-2">{form.formState.errors.root?.signIn?.message}</FieldError>
                {verifyAgain && (
                    <div className="flex flex-col items-start gap-2">
                        <p role="alert">Signed in, but your session could not be verified.</p>
                        <Button type="button" size="sm" disabled={verifying || form.formState.isSubmitting} onClick={retryVerification}>
                            Retry verification
                        </Button>
                    </div>
                )}
                <div className="flex flex-row justify-between mt-4">
                    <Button type="submit" variant="default" size="sm" className="rounded-md" disabled={verifying || form.formState.isSubmitting}>
                        Login
                    </Button>
                    <Button type="button" variant="outline" size="sm" className="rounded-md" onClick={() => navigate("/register")}>
                        Register
                    </Button>
                </div>
            </form>
        </div>
    )
}

export { Login }
