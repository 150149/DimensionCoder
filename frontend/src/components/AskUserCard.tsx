import {Markdown} from './Markdown'
import {Icon} from './icons'

interface AskUserCardProps {
    question: string
    options?: string[]
    selected: number | null
    onSelect: (idx: number) => void
    custom: string
    onCustom: (text: string) => void
    onSubmit: () => void
    busy?: boolean
    title?: string
}

export default function AskUserCard({
                                        question,
                                        options,
                                        selected,
                                        onSelect,
                                        custom,
                                        onCustom,
                                        onSubmit,
                                        busy,
                                        title = 'AI 正在等待你的回答',
                                    }: AskUserCardProps) {
    const hasOptions = !!options && options.length > 0
    const canSend = !busy && (selected != null || custom.trim().length > 0)
    return (
        <div className="ask-card">
            <div className="ask-head">
                <Icon name="message" size={12} gap={5}/>
                {title}
            </div>
            <div className="ask-question">
                <Markdown>{question}</Markdown>
            </div>
            {hasOptions && (
                <>
                    <div className="ask-options-label">请选择一项</div>
                    <div className="ask-options" role="radiogroup" aria-label="回答选项">
                        {options!.map((opt, j) => (
                            <button
                                key={j}
                                type="button"
                                role="radio"
                                aria-checked={selected === j}
                                className={`ask-option${selected === j ? ' selected' : ''}`}
                                onClick={() => onSelect(j)}
                            >
                                <span className="ask-option-dot" aria-hidden="true"/>
                                <span className="ask-option-text">{opt}</span>
                            </button>
                        ))}
                    </div>
                </>
            )}
            <div className="ask-custom">
                <div className="ask-custom-label">
                    {hasOptions ? '或自己写一个回答' : '填写回答'}
                </div>
                <textarea
                    rows={2}
                    placeholder="在此输入你的回答..."
                    value={custom}
                    onChange={(e) => onCustom(e.target.value)}
                />
            </div>
            <div className="ask-actions">
                <button
                    className="btn btn-primary"
                    disabled={!canSend}
                    onClick={onSubmit}
                >
                    <Icon name="check" size={13} gap={5}/>
                    发送回答
                </button>
            </div>
        </div>
    )
}
