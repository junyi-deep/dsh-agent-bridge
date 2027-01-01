export const acpRouteNames = {
    en: { agentCurrentConfiguration: 'Follow kernel default', agentManagedModel: 'Follow kernel default' },
    zh: { agentCurrentConfiguration: '跟随内核默认', agentManagedModel: '跟随内核默认' },
};
/** Apply display-only disambiguation after flattening ACP model options.
 * Identity (`id`) and the option value are never changed and names from
 * different profiles are intentionally not compared. */
export function disambiguateModelLabels(models) {
    const counts = new Map();
    for (const model of models)
        counts.set(model.name, (counts.get(model.name) ?? 0) + 1);
    return models.map((model) => {
        if ((counts.get(model.name) ?? 0) < 2)
            return model;
        if (model.id !== model.name)
            return { ...model, name: `${model.name} · ${model.id}` };
        const description = model.description?.split(/\r?\n/, 1)[0]?.trim();
        if (description !== undefined && description.length > 0) {
            const short = description.length > 80 ? `${description.slice(0, 77)}...` : description;
            return { ...model, name: `${model.name} · ${short}` };
        }
        return model;
    });
}
