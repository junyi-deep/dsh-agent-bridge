// A model/selection without effort explicitly clears the older choice.
// Headers also carry resolved defaults, so never infer intent from them.
export function rememberedEffort(events, target) {
    for (let i = events.length - 1; i >= 0; i--) {
        const row = events[i];
        if (row.type === 'model/selection' &&
            row.data.provider === target.provider &&
            row.data.model === target.model)
            return row.data.reasoningEffort;
    }
}
