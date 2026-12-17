import { useTranslation } from "react-i18next"
import { cn } from "cn"
import { Loader2Icon } from "lucide-react"

function Spinner({
  className,
  ...props
}) {
  const { t } = useTranslation()
  return (
    <Loader2Icon
      data-slot="spinner"
      role="status"
      aria-label={t("shared:loading")}
      className={cn("size-4 animate-spin", className)}
      {...props} />
  );
}

export { Spinner }
