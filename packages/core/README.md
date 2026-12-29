# h5p2elpx

Convert H5P (`.h5p`) and ADC (`.zip`) content into editable eXeLearning `.elpx`
projects, from the command line or in the browser.

## Command line

Needs Node 22.12 or newer.

```bash
npx h5p2elpx convert activity.h5p -o activity.elpx
npx h5p2elpx inspect activity.h5p
npx h5p2elpx validate activity.elpx
```

The result opens in eXeLearning. For the web page it carries to have its styles and
scripts too, add the eXeLearning runtime with `--template template.elpx`
([download it](https://github.com/ateeducacion/h5p2elpx/raw/main/fixtures/elpx/template.elpx), 10 MB).

## Library

Browser-safe, and entirely in memory:

```ts
import { importH5pAsElpx } from "h5p2elpx";

const { elpx, report } = await importH5pAsElpx(await file.arrayBuffer(), {
  filename: file.name,
  templateElpx // required: host-supplied eXeLearning template bytes
});
```

See the [library API](https://github.com/ateeducacion/h5p2elpx/blob/main/docs/library-api.md)
and the [repository](https://github.com/ateeducacion/h5p2elpx#readme), with the list of
supported H5P types.
