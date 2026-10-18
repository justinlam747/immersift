// V1 focuses on tracking. Retain interaction prototypes for explicit development builds.
export const EXPERIMENTAL_OBJECT_INTERACTIONS = import.meta.env.VITE_EXPERIMENTAL_OBJECT_INTERACTIONS === 'true';

// Keep the legacy sidebar available only to explicit development builds.
export const OUTPUT_SIDEBAR_ENABLED = import.meta.env.VITE_OUTPUT_SIDEBAR === 'true';
