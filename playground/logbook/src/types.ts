export type Entry = { id: string; time: string; text: string; position: string }

export type Conditions = { wind: string; sea: string; visibility: string; pressure: number }

export type LogbookCargo = {
  vessel: string
  /** When the cargo ran, ms UTC */
  issued: number
  /** The how-manyth run of the cargo in the process that ran it */
  run: number
  entries: Entry[]
  conditions: Conditions
}

/** HH:MM UTC: the same string on the server and in the browser, whatever their time zones */
export const utcTime = (at: number) => `${new Date(at).toISOString().slice(11, 16)} UTC`
