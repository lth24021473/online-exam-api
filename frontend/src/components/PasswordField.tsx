import { useState } from 'react'

interface PasswordFieldProps {
  id: string
  name?: string
  label: string
  autoComplete: 'current-password' | 'new-password'
  minLength?: number
  value?: string
  onChange?: (value: string) => void
}

export default function PasswordField({
  id,
  name,
  label,
  autoComplete,
  minLength = 6,
  value,
  onChange,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false)
  const controlledProps =
    value !== undefined && onChange
      ? { value, onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.value) }
      : {}

  return (
    <div className="password-field">
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        name={name ?? id}
        type={visible ? 'text' : 'password'}
        placeholder={label}
        autoComplete={autoComplete}
        minLength={minLength}
        required
        {...controlledProps}
      />
      <button
        className="password-toggle"
        type="button"
        onClick={() => setVisible(!visible)}
        aria-label={visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
        aria-pressed={visible}
      >
        {visible ? 'Ẩn' : 'Hiện'}
      </button>
    </div>
  )
}
