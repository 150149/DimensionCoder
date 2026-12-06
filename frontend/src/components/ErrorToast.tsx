import ToastShell from './motion/ToastShell'

interface ErrorToastProps {
  message: string
  onClose: () => void
  variant?: 'error' | 'success'
}

export default function ErrorToast({message, onClose, variant = 'error'}: ErrorToastProps) {
  return <ToastShell message={message} onClose={onClose} variant={variant} duration={3000}/>
}
