import type {ReactNode} from 'react'
import {AnimatePresence, motion} from 'framer-motion'
import {DUR_BASE, EASE_STANDARD} from '../../theme/motion'

interface CollapseProps {
    open: boolean
    keepMounted?: boolean
    className?: string
    children: ReactNode
}

export default function Collapse({open, keepMounted = false, className, children}: CollapseProps) {
    const visible = open || keepMounted
    return (
        <AnimatePresence initial={false}>
            {visible && (
                <motion.div
                    style={{overflow: 'hidden'}}
                    initial={keepMounted ? false : {height: 0, opacity: 0}}
                    animate={{
                        height: open ? 'auto' : 0,
                        opacity: 1,
                        transition: {duration: DUR_BASE, ease: EASE_STANDARD}
                    }}
                    exit={{
                        height: 0, opacity: 0,
                        transition: {duration: DUR_BASE, ease: EASE_STANDARD}
                    }}
                >
                    <div className={className}>{children}</div>
                </motion.div>
            )}
        </AnimatePresence>
    )
}
