import type {ReactNode} from 'react'
import type {HTMLMotionProps} from 'framer-motion'
import {AnimatePresence, motion} from 'framer-motion'
import {DUR_BASE, EASE_STANDARD} from '../../theme/motion'

type FadeProps = { show: boolean; children?: ReactNode } & HTMLMotionProps<'div'>

export default function Fade({show, children, ...rest}: FadeProps) {
    return (
        <AnimatePresence>
            {show && (
                <motion.div
                    initial={{opacity: 0}}
                    animate={{opacity: 1, transition: {duration: DUR_BASE, ease: EASE_STANDARD}}}
                    exit={{opacity: 0, transition: {duration: DUR_BASE, ease: EASE_STANDARD}}}
                    {...rest}>
                    {children}
                </motion.div>
            )}
        </AnimatePresence>
    )
}
