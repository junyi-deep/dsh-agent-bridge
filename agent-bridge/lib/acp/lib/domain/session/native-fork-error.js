/** Expected refusal; the native child is preserved and no provenance is replaced. */
export class AcpNativeForkError extends Error {
    reason;
    name = 'AcpNativeForkError';
    constructor(reason, message) {
        super(message);
        this.reason = reason;
    }
}
