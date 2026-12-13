import { MARINER_PROJ_DEFAULT_NAME } from '../constants'
import { slugify } from './slugify'

/** An app's name: its config's `mariner`, else its package.json's name, slugified, else `mariner-fe` */
export const appName = (configured: string | undefined, packageName: string | undefined) =>
  slugify(configured || packageName) || MARINER_PROJ_DEFAULT_NAME
