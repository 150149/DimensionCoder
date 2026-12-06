import type {ReactNode} from 'react'
import {useEffect} from 'react'
import {createPortal} from 'react-dom'

interface ModalShellProps {
    open: boolean
    onRequestClose?: () => void
    modalClassName?: string
    children: ReactNode
}

export default function ModalShell({open, onRequestClose, modalClassName, children}: ModalShellProps) {
    useEffect(() => {
        if (!open || !onRequestClose) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onRequestClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [open, onRequestClose])

    if (!open) return null
    return createPortal(
        <div
            className="modal-overlay show"
            onClick={onRequestClose}
        >
            <div className={`modal${modalClassName ? ' ' + modalClassName : ''}`}
                 onClick={(e) => e.stopPropagation()}>
                {children}
            </div>
        </div>,
        document.body,
    )
}
