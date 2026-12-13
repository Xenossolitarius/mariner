/** The part of JSON Schema `fleet.schema.json` uses */
export type Schema = {
  $ref?: string
  type?: string
  enum?: string[]
  const?: string | boolean
  minimum?: number
  maximum?: number
  items?: Schema
  properties?: Record<string, Schema>
  additionalProperties?: boolean | Schema
  required?: string[]
  anyOf?: Schema[]
  definitions?: Record<string, Schema>
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const range = ({ minimum, maximum }: Schema) =>
  minimum === undefined ? '' : maximum === undefined ? ` from ${minimum}` : ` from ${minimum} to ${maximum}`

/** What a value has to be, in words: `a whole number from 1, or auto` */
const expected = (schema: Schema): string => {
  if (schema.anyOf) return schema.anyOf.map(expected).join(', or ')
  if (schema.enum) return `one of: ${schema.enum.join(', ')}`
  if (schema.const !== undefined) return String(schema.const)
  switch (schema.type) {
    case 'integer':
      return `a whole number${range(schema)}`
    case 'boolean':
      return 'true or false'
    case 'array':
      return 'a list of names'
    case 'object':
      return 'an object'
    default:
      return 'text'
  }
}

/** The value is of the schema's kind (its parts are not looked at) */
const fits = (value: unknown, schema: Schema): boolean => {
  if (schema.enum) return typeof value === 'string' && schema.enum.includes(value)
  if (schema.const !== undefined) return value === schema.const
  switch (schema.type) {
    case 'integer':
      return (
        Number.isInteger(value) &&
        (value as number) >= (schema.minimum ?? -Infinity) &&
        (value as number) <= (schema.maximum ?? Infinity)
      )
    case 'array':
      return Array.isArray(value)
    case 'object':
      return isObject(value)
    default:
      return typeof value === schema.type
  }
}

/** Says what is wrong with a key the schema does not have (`dev`'s `prot`), given the ones it has */
export type UnknownKey = (path: string[], known: string[]) => string

/**
 * What is wrong with a value by its schema, each problem naming the key (`"dev.port" must be a whole number from 1 to
 * 65535`). Written out for `fleet.schema.json`'s few keywords instead of asking Ajv, whose errors for a value that may
 * be one of several kinds name every kind's, and which takes longer to load than a command that needs nothing else. An
 * `undefined` value is a key left out (`port: process.env.PORT`…)
 */
export const schemaProblems = (value: unknown, root: Schema, unknown: UnknownKey): string[] => {
  const resolve = (schema: Schema): Schema =>
    schema.$ref ? root.definitions![schema.$ref.slice('#/definitions/'.length)]! : schema

  const check = (current: unknown, given: Schema, path: string[]): string[] => {
    if (current === undefined) return []
    const schema = resolve(given)
    const kinds = schema.anyOf?.map(resolve) ?? [schema]
    const kind = kinds.find((candidate) => fits(current, candidate))
    if (!kind)
      return [`${path.length > 0 ? `"${path.join('.')}"` : 'it'} must be ${expected({ ...schema, anyOf: kinds })}`]
    if (Array.isArray(current)) {
      return current.every((item) => fits(item, kind.items ?? {}))
        ? []
        : [`"${path.join('.')}" must be a list of names`]
    }
    if (!isObject(current)) return []
    const { properties = {}, additionalProperties = true, required = [] } = kind
    return [
      ...required
        .filter((key) => current[key] === undefined)
        .map((key) => `"${[...path, key].join('.')}" is missing: ${expected(resolve(properties[key]!))}`),
      ...Object.entries(current).flatMap(([key, item]) => {
        const own = Object.hasOwn(properties, key) ? properties[key]! : additionalProperties
        if (own === true) return []
        return own === false
          ? item === undefined
            ? []
            : [unknown([...path, key], Object.keys(properties))]
          : check(item, own, [...path, key])
      }),
    ]
  }
  return check(value, root, [])
}
