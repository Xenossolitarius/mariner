import fs from 'node:fs'
import fsp from 'node:fs/promises'

/** A JSON file's content, or null when it is missing or not valid JSON */
export const getJSON = async <T>(filePath: string): Promise<T | null> => {
  try {
    return JSON.parse(await fsp.readFile(filePath, 'utf8')) as T
  } catch {
    return null
  }
}

/** {@link getJSON}, synchronously */
export const readJsonSync = <T>(filePath: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
  } catch {
    return null
  }
}
