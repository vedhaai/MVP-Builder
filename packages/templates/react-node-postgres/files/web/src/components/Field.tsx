import { useId, useState, type InputHTMLAttributes } from "react";
import { Icon, type IconName } from "./Icon";

interface Props extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: string;
  error?: string;
  /** An icon shown inside the field, on the left. */
  icon?: IconName;
}

/** A labelled input. The label, hint and error are wired to the input for assistive tech. Password fields get a show/hide button. */
export function Field({ label, hint, error, id, icon, type, ...rest }: Props) {
  const auto = useId();
  const inputId = id ?? auto;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const [revealed, setRevealed] = useState(false);
  const isPassword = type === "password";
  const input = (
    <input
      id={inputId}
      className="input"
      type={isPassword && revealed ? "text" : type}
      aria-invalid={error ? true : undefined}
      aria-describedby={[hintId, errorId].filter(Boolean).join(" ") || undefined}
      {...rest}
    />
  );
  return (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      {icon || isPassword ? (
        <div className={`input-wrap${icon ? " has-icon" : ""}${isPassword ? " has-action" : ""}`}>
          {icon && (
            <span className="input-icon" aria-hidden="true">
              <Icon name={icon} />
            </span>
          )}
          {input}
          {isPassword && (
            <button
              type="button"
              className="input-action"
              aria-pressed={revealed}
              aria-label={revealed ? "Hide characters" : "Show characters"}
              onClick={() => setRevealed((v) => !v)}
            >
              <Icon name={revealed ? "eyeOff" : "eye"} />
            </button>
          )}
        </div>
      ) : (
        input
      )}
      {hint && (
        <span id={hintId} className="field-hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={errorId} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}
