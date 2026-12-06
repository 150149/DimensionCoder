import type {HTMLAttributes, ReactNode} from 'react'
import {AnimatePresence, motion} from 'framer-motion'
import {DUR_BASE, EASE_STANDARD} from '../../theme/motion'

export function AnimateList({children}: { children: ReactNode }) {
    return <AnimatePresence>{children}</AnimatePresence>
}

interface MotionItemProps extends HTMLAttributes<HTMLDivElement> {
    children: ReactNode
}

export function MotionItem({children, ...rest}: MotionItemProps) {
    return (
        <motion.div
            layout
            initial={{opacity: 0, y: -8}}
            animate={{
                opacity: 1, y: 0,
                transition: {duration: DUR_BASE, ease: EASE_STANDARD}
            }}
            exit={{
                opacity: 0, height: 0, overflow: 'hidden',
                transition: {duration: DUR_BASE, ease: EASE_STANDARD}
            }}
        >
            <div {...rest}>{children}</div>
        </motion.div>
    )
}
