#!/usr/bin/env node
import { program } from 'commander'
import './commands'
import { WORKING_IN } from './messages'
import { exit } from './steps/exit'
import { start } from './steps/start'

export const run = async () => {
  console.log(WORKING_IN(process.cwd()))
  start()
  await program.parseAsync()
}

// Ctrl+C: stop every server and worker this process started
process.on('SIGINT', () => {
  exit()
})
