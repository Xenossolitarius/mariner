# Environment Variables

An address that differs between your machine, staging and production belongs in a variable. Put it in a `.env` file in the app's folder, under a name that starts with `MARINER_`, and the app's code can read it:

```bash
# catalog/.env
MARINER_API_URL=https://api.example.com
```

```ts
// anywhere in the app
const api = import.meta.env.MARINER_API_URL
const response = await fetch(`${api}/products`)
```

`sail dev` and `sail build` put the value into the code. That makes it public, so a secret goes another way:

<Diagram label="Two ways for a variable. MARINER_API_URL in a .env file goes through sail build into the app’s code, which every visitor can read. API_TOKEN in the server’s environment is read by cargo.ts on the server, and only the data it fetches reaches the browser.">
  <div class="m-column" style="gap: 18px">
    <Flow>
      <Box kind="file" title="MARINER_API_URL" note="in .env" />
      <Arrow label="sail build" />
      <Box kind="catalog" title="The app’s code" note="holds the value, anyone can read it" />
    </Flow>
    <Flow>
      <Box kind="file" title="API_TOKEN" note="on the server" />
      <Arrow label="cargo.ts" />
      <Box kind="catalog" title="The app’s data" note="holds the answer, never the token" />
    </Flow>
  </div>
</Diagram>

## Which Variable Goes Where

| Name                          | Who reads it                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `MARINER_…`                   | The app's code, as `import.meta.env.MARINER_…`                                                 |
| `VITE_…`, or any other prefix | Nobody in the app's code: `import.meta.env.VITE_API_URL` is `undefined`                        |
| Any name                      | The app's [cargo](./cargo), as `process.env.…`, from the environment of the process it runs in |
| `SAIL_…`                      | The `sail` command, as a [default for its options](#defaults-for-sail)                         |

Vite alone exposes `VITE_` variables. In Mariner the prefix is `MARINER_`, for every app, and an app's config cannot change it.

::: warning
Never put a password, a token or a private address in a `MARINER_` variable. It ends up in a file that every visitor can open.
:::

## Modes

A **mode** is a name for the environment you build for. It picks one more file, `.env.{mode}`, whose values win over those in `.env`:

```bash
# .env
MARINER_API_URL=https://api.example.com

# .env.staging
MARINER_API_URL=https://api.staging.example.com
```

`sail dev` runs in the mode `development` and `sail build` in `production`. Choose another one with `--mode`:

```bash
sail dev --mode staging
sail build --mode staging
```

Any name works. `test`, with a `.env.test`, is a common one for pointing an app at a test server without touching the other files.

For values of one machine only, use `.env.local`, or `.env.staging.local` for one mode, and add `*.local` to `.gitignore`.

When you change a `.env` file while `sail dev` runs, press <kbd>r</kbd> in its console.

## Secrets, and Values Set at Deploy Time

A `MARINER_` value is fixed when you build. When it must be secret, or must come from the server you deploy to, read it in the app's [cargo](./cargo), the function that fetches data on the server:

```ts
// cargo.ts (cargo mode runtime or inline)
export const cargo = async () => {
  const response = await fetch(`${process.env.API_URL}/flags`, {
    headers: { Authorization: `Bearer ${process.env.API_TOKEN}` },
  })
  return response.json()
}
```

With the cargo mode `runtime` or `inline`, `process.env` is the server's on each request (`sail serve`, or the [Nitro module](./nitro)'s server), so one build works in staging and in production. With `build`, the default, it is the build's, read once. See [Environment Variables in cargo](./cargo#environment-variables).

## Defaults for `sail`

A variable that starts with `SAIL_` sets the default of a `sail` option: `SAIL_PORT=4000` does what `--port 4000` does, and a flag on the command line wins over it.

```bash
SAIL_PORT=4000 SAIL_FLEET=storefront sail dev
```

Set one in your shell or your CI for one machine. What the whole team uses belongs in the [fleet config](./fleets#configure-the-whole-workspace). The command line reads them and your apps never see them. See [the list](../api/cli/#environment-variables) in the CLI reference.

## Advanced

### Which File Wins

Mariner reads these files, each one over the one before:

| File                | Read in    | In git? |
| ------------------- | ---------- | ------- |
| `.env`              | Every mode | Yes     |
| `.env.local`        | Every mode | No      |
| `.env.{mode}`       | This mode  | Yes     |
| `.env.{mode}.local` | This mode  | No      |

A variable that is set in the shell wins over all of them.

### Which Folder

The files are the app's own: Mariner reads them in the folder of its `mariner.config.ts`, not at the root of the workspace.

The apps of a [shared fleet](./fleets#shared-mode) run in one Vite, so they have one set of files. It is read in the folder that holds all of the fleet's apps, such as `apps/` for `apps/catalog` and `apps/orders`. An `.env` file in one app's folder has no effect there.

### `.env` Files and Cargo

A [cargo](./cargo) gets the same `import.meta.env` as the app's code: the `MARINER_` values of the same files, in the same folder, and of the shell. In `sail dev` and in a `build` cargo they are read when it runs; in a `runtime` or `inline` cargo they are the build's.

`process.env` is another thing: a `.env` file does not fill it. Set what a cargo reads there in the environment of the process that runs it: the shell you start `sail dev` in, or the server.
