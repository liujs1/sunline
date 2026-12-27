import { findAlignments } from './alignment.js';

self.onmessage = ({ data }) => {
  try {
    self.postMessage({ results: findAlignments(data) });
  } catch {
    self.postMessage({ error: '无法计算对齐日期，请检查机位、日期和目标高度。' });
  }
};
