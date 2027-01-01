import { LESSON_PHASES } from "./prompt.mjs";

const stages = [
  {say:"Сложение объединяет группы. На столе два яблока. Сколько яблок сейчас?"},
  {say:"Добавим ещё одно яблоко. Сколько стало?",board:[
    {type:"choice",prompt:"Выбери сумму двух и одного",options:["2","3","4"]}]},
  {say:"Теперь прибавь к трём ещё два. Запиши число на карточке.",board:[
    {type:"fill",kind:"number",prompt:"3 + 2 = ?"}]},
  {say:"Проверим обратным действием. Сколько будет пять минус два?",board:[
    {type:"equation",lines:["5 − 2 = ?"]}]},
  {say:"Подведём итог. Три плюс два равно пяти. Вычитание помогает проверить сумму.",board:[
    {type:"result",ok:true,text:"3 + 2 = 5, проверка 5 − 2 = 3"}]},
];

export function mockReply(task, turn=0) {
  if (task==="photo") return "На столе два яблока. Положили ещё одно. Сколько стало?";
  if (task==="homework") return JSON.stringify({say:"Что известно из условия задачи?",done:false,verdict:"ungraded"});
  const index = Math.min(turn,stages.length-1);
  return JSON.stringify({...stages[index],phase:LESSON_PHASES[index],done:index===stages.length-1,
    verdict:index ? "correct" : "ungraded"});
}

// A short, quiet test tone, mono PCM16 at 16 kHz.
export function mockWav() {
  const samples = 4000, data = Buffer.alloc(44+samples*2);
  data.write("RIFF");
  data.writeUInt32LE(data.length-8,4);
  data.write("WAVEfmt ",8);
  data.writeUInt32LE(16,16);
  data.writeUInt16LE(1,20);
  data.writeUInt16LE(1,22);
  data.writeUInt32LE(16000,24);
  data.writeUInt32LE(32000,28);
  data.writeUInt16LE(2,32);
  data.writeUInt16LE(16,34);
  data.write("data",36);
  data.writeUInt32LE(samples*2,40);
  for (let i=0;i<samples;i++) {
    const fade = Math.min(1,i/160,(samples-i)/160);
    data.writeInt16LE(Math.round(1800*fade*Math.sin(2*Math.PI*440*i/16000)),44+i*2);
  }
  return data;
}
