import { convert } from "@ateeducacion/h5p2elpx-core";

// Zipping is synchronous, and seconds long for a big video: here it does not freeze the page.
self.onmessage = async ({ data: [inputs, options] }) => {
  try {
    const { elpx, report } = await convert(inputs, options);
    self.postMessage({ elpx, report }, { transfer: [elpx.buffer] });
  } catch (err) {
    self.postMessage({ error: (err as Error).message });
  }
};
