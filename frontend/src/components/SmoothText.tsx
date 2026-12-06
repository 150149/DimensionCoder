import {useEffect, useRef} from 'react'
import {useSmoothStreamContent} from '../hooks/useSmoothStream'
import {Markdown} from './Markdown'

interface SmoothTextProps {
    text: string
    active: boolean
    streamKey: string
    onReveal?: () => void
    resume?: boolean
    onDrained?: () => void
}

export default function SmoothText({text, active, streamKey, onReveal, resume, onDrained}: SmoothTextProps) {
    const shown = useSmoothStreamContent(text, {enabled: true, inputComplete: !active, streamKey, resume, onDrained})
    const lastLenRef = useRef(-1)
    useEffect(() => {
        if (shown.length === lastLenRef.current) return
        lastLenRef.current = shown.length
        onReveal?.()
    }, [shown, onReveal])
    if (active === false && shown === text) {
        return <Markdown>{text}</Markdown>
    }
    return (
        <>
            {shown}
            <span className="stream-cursor"/>
        </>
    )
}
