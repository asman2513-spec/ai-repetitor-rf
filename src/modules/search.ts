import type { EduModule, TopicHit } from "./schema.ts";

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[«»"']/g, "")
    .replace(/[^a-zа-я0-9\s+-]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const topicIndex = new WeakMap<EduModule, TopicHit[]>();
export function listTopics(module: EduModule): TopicHit[] {
  const cached = topicIndex.get(module);
  if (cached) return cached;
  const hits: TopicHit[] = [];
  for (const chapter of module.chapters) {
    for (const paragraph of chapter.paragraphs) {
      for (const topic of paragraph.topics) {
        hits.push({
          topic,
          chapterTitle: chapter.title,
          paragraphTitle: paragraph.title,
          score: 0,
        });
      }
    }
  }
  topicIndex.set(module, hits);
  return hits;
}

export function searchTopics(module: EduModule, query: string): TopicHit[] {
  const needle = normalize(query);
  if (!needle) return listTopics(module);
  const words = needle.split(" ").filter((word) => word.length > 2);
  return listTopics(module)
    .map((hit) => {
      const title = normalize(hit.topic.title);
      const paragraph = normalize(hit.paragraphTitle);
      const chapter = normalize(hit.chapterTitle);
      const keys = hit.topic.keywords.map((word) => normalize(word));
      let score = 0;
      if (title === needle) score += 12;
      if (title.includes(needle) || needle.includes(title)) score += 8;
      if (paragraph.includes(needle) || chapter.includes(needle)) score += 4;
      for (const word of words) {
        if (title.includes(word)) score += 3;
        if (keys.some((key) => key.includes(word))) score += 5;
        if (paragraph.includes(word)) score += 2;
      }
      return { ...hit, score };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score);
}

export function followingTopic(module: EduModule, topicId: string): TopicHit | undefined {
  const topics = listTopics(module);
  const index = topics.findIndex(hit => hit.topic.id === topicId);
  return index >= 0 ? topics[index + 1] : undefined;
}
