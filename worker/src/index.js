export default {
 async fetch(request, env) {
  const origin=request.headers.get("Origin")||"";
  const allowed=(env.ALLOWED_ORIGIN||"https://vicdayneko-sys.github.io").split(",").map(x=>x.trim());
  const cors={"Access-Control-Allow-Origin":allowed.includes(origin)?origin:allowed[0],"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type","Vary":"Origin"};
  if(request.method==="OPTIONS")return new Response(null,{headers:cors});
  const url=new URL(request.url);
  if(url.pathname!=="/api/research"||request.method!=="POST")return json({error:"Not found"},404,cors);
  try{
   const length=Number(request.headers.get("Content-Length")||0);
   if(length>7000)return json({error:"Запрос слишком большой."},413,cors);
   const body=await request.json();
   const regions={
    tver:{label:"Тверская область",queries:["Тверская губерния список населённых мест","Тверская губерния памятная книжка","Тверская губерния исторические деревни"]},
    moscow:{label:"Московская область и Московская губерния",queries:["Московская губерния список населённых мест","Московская губерния памятная книжка","Московская губерния исторические деревни"]},
    rostov:{label:"Ростовская область и Область Войска Донского",queries:["Область Войска Донского список населённых мест","Донская область памятная книжка","Область Войска Донского станицы хутора"]},
    vladivostok:{label:"Владивосток и Приморский край",queries:["Приморская область список населённых мест","Приморская область исторические поселения","Владивосток Приморье старые карты справочник"]}
   };
   const region=regions[body.region];
   const area=String(body.area||"").trim().slice(0,120);
   if(!region||area.length<2)return json({error:"Укажи регион и название района или населённого пункта."},400,cors);
   const searchTerms=region.queries.slice(0,2).map(term=>area+" "+term);
   const batches=await Promise.all(searchTerms.map(async term=>{
    const [ia,gb]=await Promise.all([
     fetch("https://archive.org/advancedsearch.php?q="+encodeURIComponent('('+term+') AND mediatype:texts')+"&fl[]=identifier,title,description,year,date&rows=6&page=1&output=json").then(r=>r.ok?r.json():null).catch(()=>null),
     fetch("https://www.googleapis.com/books/v1/volumes?q="+encodeURIComponent(term)+"&maxResults=6&printType=books").then(r=>r.ok?r.json():null).catch(()=>null)
    ]);
    const found=[];
    for(const d of ia?.response?.docs||[])found.push({provider:"Internet Archive",title:d.title||d.identifier,description:plain(d.description||"Оцифрованное историческое издание."),date:d.year||d.date||"",url:"https://archive.org/details/"+encodeURIComponent(d.identifier)});
    for(const v of gb?.items||[]){const info=v.volumeInfo||{};found.push({provider:"Google Books",title:info.title||"Без названия",description:plain(info.description||"Библиографическая запись книги."),date:info.publishedDate||"",url:info.infoLink||("https://books.google.com/books?id="+encodeURIComponent(v.id))});}
    return found;
   }));
   const seen=new Set(),sources=[];
   for(const item of batches.flat()){const key=item.provider+"|"+item.title;if(!seen.has(key)){seen.add(key);sources.push(item);}}
   const clues=Array.isArray(body.clues)?body.clues.slice(0,8).map(x=>String(x).slice(0,30)):[];
   const prompt=[
    "Ты историко-библиографический помощник. Отвечай по-русски.",
    "Не выдумывай названия деревень, документы, даты, архивные шифры или координаты.",
    "Отделяй подтверждённые сведения из найденных библиографических записей от предположений.",
    "Если найденные записи не подтверждают существование конкретного поселения, прямо скажи это.",
    "Не выдавай гипотезы о местонахождении археологических объектов. Не предлагай копать на памятниках археологии или охраняемых территориях.",
    "Объясни, какие названия, варианты написания и административные изменения стоит проверить в официальных архивах.",
    "Регион: "+region.label,
    "Запрос: "+area,
    "Период: "+String(body.period||"не указан"),
    "Наблюдения на карте: "+clues.join(", "),
    "Заметки пользователя: "+String(body.notes||"").slice(0,1000),
    "Найденные открытые библиографические записи (единственная фактическая база для выводов):",
    JSON.stringify(sources.slice(0,16))
   ].join("\n\n");
   const result=await env.AI.run("@cf/meta/llama-3.1-8b-instruct",{messages:[{role:"system",content:"Ты аккуратный исследователь исторических источников. Не галлюцинируй факты."},{role:"user",content:prompt}],max_tokens:1100,temperature:0.2});
   const analysis=result?.response||result?.choices?.[0]?.message?.content||"Модель не вернула анализ.";
   return json({model:"Llama 3.1 · Workers AI",analysis,sources:sources.slice(0,16),searched:{internetArchive:true,googleBooks:true}},200,cors);
  }catch(e){return json({error:"Ошибка обработки запроса: "+String(e.message||e).slice(0,180)},500,cors);}
 }
};
function plain(value){return String(Array.isArray(value)?value.join(" "):value).replace(/<[^>]*>/g," ").replace(/\s+/g," ").slice(0,700);}
function json(data,status,headers){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...headers}});}
