import {useEffect, useRef} from 'react'
import {AnimatePresence, motion} from 'framer-motion'
import {DUR_BASE, EASE_STANDARD} from '../../theme/motion'

interface ToastShellProps {
    message: string
    onClose: () => void
    variant?: 'error' | 'success'
    duration?: number
}

export default function ToastShell({message, onClose, variant = 'error', duration = 3000}: ToastShellProps) {
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose
    useEffect(() => {
        if (!message) return
        const timer = window.setTimeout(() => onCloseRef.current(), duration)
        return () => window.clearTimeout(timer)
    }, [message, duration])
    return (
        <AnimatePresence>
            {!!message && (
                <motion.div
                    className={`error-toast${variant === 'success' ? ' success' : ''}`}
                    onClick={onClose}
                    initial={false}
                    exit={{opacity: 0, transition: {duration: DUR_BASE, ease: EASE_STANDARD}}}
                >{message}</motion.div>
            )}
        </AnimatePresence>
    )
}
