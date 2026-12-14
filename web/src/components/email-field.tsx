import { useId, useState } from "react"
import { Input } from "@/components/ui/input"

export function EmailField({ invite = false }: { invite?: boolean }) {
  const id = useId()
  const [error, setError] = useState("")
  return (
    <div className={invite ? "min-w-0 flex-1" : "my-4"}>
      <label htmlFor={id} className={invite ? "sr-only" : undefined}>
        {invite ? "Existing account email" : "Email"}
      </label>
      <Input
        id={id}
        type="text"
        inputMode="email"
        autoComplete={invite ? "off" : "username"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        placeholder={invite ? "Existing account email" : undefined}
        className={invite ? "h-9" : "h-11"}
        name="email"
        maxLength={254}
        required
        pattern="[^\s@]+@[^\s@]+"
        aria-invalid={!!error}
        aria-describedby={error ? id + "-error" : undefined}
        onInput={() => setError("")}
        onInvalid={(event) => {
          event.preventDefault()
          setError(
            event.currentTarget.validity.valueMissing
              ? "Enter your email address."
              : "Enter a valid email address."
          )
          event.currentTarget.focus()
        }}
      />
      {error && (
        <p
          role="alert"
          id={id + "-error"}
          className="mt-1 text-sm text-destructive"
        >
          {error}
        </p>
      )}
    </div>
  )
}
