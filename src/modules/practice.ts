import { isEduModule, type EduModule, type EduTopic } from "./schema.ts";
import { listTopics } from "./search.ts";

export function excerpts(modules: EduModule[]) {
  return modules.filter(m => m.category === "custom" && !m.outline && !m.id.startsWith("practice-"))
    .flatMap(source => listTopics(source).filter(({ topic }) => topic.facts.some(f => f.trim()))
      .map(({ topic }) => ({ source, topic })));
}

// An excerpt is chosen by the family. It must remain distinct from graded courses.
export async function practiceCard(program: EduModule, heading: EduTopic, source: EduModule,
  topic: EduTopic, location: string, goal: string, question: string, criterion: string): Promise<EduModule> {
  const facts = topic.facts.map(x => x.trim()).filter(Boolean).slice(0, 6);
  if (!facts.length || facts.some(f => f.length > 240) || !program.outline ||
      !listTopics(program).some(hit => hit.topic === heading) ||
      !excerpts([source]).some(hit => hit.topic === topic) ||
      [location, goal, question, criterion].some(s => !s.trim() || s.length > 180)) {
    throw new Error("Выберите фрагмент с короткими утверждениями и заполните все поля карточки.");
  }
  const bytes = new TextEncoder().encode(JSON.stringify([program.id,program.revision,heading.id,source.id,
    topic.id,location,goal,question,criterion,facts]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  const revision = [...hash].map(n => n.toString(16).padStart(2,"0")).join("");
  const card: EduModule = {
    format:"ai-repetitor-module", version:1, id:"practice-" + revision, revision, category:"custom", demo:false,
    title:heading.title, level:program.level, subject:program.subject,
    sourceNote:"Практика без зачёта. " + program.title + " · " + source.title + ", " + location +
      ". Фрагмент «" + topic.title + "». Версия " + revision.slice(0,12) + ". Критерий — " + criterion,
    chapters:[{id:"program",title:program.title,paragraphs:[{id:"excerpt",title:topic.title,topics:[{
      id:"practice",title:heading.title,keywords:heading.keywords,goals:[goal,"Критерий ответа — " + criterion],
      questions:[question],facts,boardTitle:heading.title,boardLines:facts.slice(0,2),
    }]}]}],
  };
  if (!isEduModule(card)) throw new Error("Проверьте размер полей карточки.");
  return card;
}
