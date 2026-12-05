// Import first in every file that builds the playground. `sail build` runs with NODE_ENV unset, so
// Vite builds for production; Vitest sets NODE_ENV=test, which would build React's jsx-dev-runtime
// and Vue's development code instead. Builds here must match the CLI's, or dist/ (shared by these
// files and by `sail build`) would differ depending on who built it.
process.env.NODE_ENV = 'production'
