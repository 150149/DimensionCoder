interface FlowNodeStep {
    step_id: string
    parallel_with?: string[] | null
}

export type FlowNode<T extends FlowNodeStep> =
    | { kind: 'single'; step: T }
    | { kind: 'parallel'; steps: T[] }

export function buildFlowNodes<T extends FlowNodeStep>(groupSteps: T[]): FlowNode<T>[] {
    const nodes: FlowNode<T>[] = []
    let i = 0
    while (i < groupSteps.length) {
        const cur = groupSteps[i]
        const next = groupSteps[i + 1]
        const linked = (a: T, b: T) =>
            (a.parallel_with ?? []).includes(b.step_id)
            || (b.parallel_with ?? []).includes(a.step_id)
        if (next && linked(cur, next)) {
            const group = [cur, next]
            let j = i + 2
            while (j < groupSteps.length) {
                const cand = groupSteps[j]
                if (group.some((g) => linked(g, cand))) {
                    group.push(cand)
                    j++
                } else break
            }
            nodes.push({kind: 'parallel', steps: group})
            i = j
        } else {
            nodes.push({kind: 'single', step: cur})
            i++
        }
    }
    return nodes
}
