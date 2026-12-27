import { regions } from './regions.js';
import { searchIndex, warmIndexes } from './search-index.js';

// Keep the decoded city indexes in this worker. Only return the requested
// points and region IDs; the main thread owns the original region objects.
self.onmessage = async ({ data }) => {
  if (data.warm) return warmIndexes();
  const { id, text, regionId, kind, limit } = data;
  try {
    const active = regions.find((region) => region.id === regionId);
    const results = await searchIndex(text, active, kind, limit);
    self.postMessage({ id, rows: results.map(({ point, region }) => [point, region.id]) });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
