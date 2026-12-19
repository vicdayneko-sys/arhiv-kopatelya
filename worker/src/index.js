export default {
 async fetch(request, env) {
  const origin=request.headers.get("Origin")||"";
  const allowed=[...new Set(["https://vicdayneko-sys.github.io",...(env.ALLOWED_ORIGIN||"").split(",").map(x=>x.trim().replace(/\\/+$/,"")).filter(Boolean)])];
  const cors={"Access-Control-Allow-Origin":allowed.includes(origin)?origin:allowed[0],"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type","Access-Control-Max-Age":"86400","Vary":"Origin"};
  if(request.method==="OPTIONS")return new Response(null,{headers:cors});
  const url=new URL(request.url);
  if(url.pathname!=="/api/research"||request.method!=="POST")return json({error:"Not found"},404,cors);
  try{
   const length=Number(request.headers.get("Content-Length")||0);
   if(length>7000)return json({error:"Запрос слишком большой."},413,cors);
   const body=await request.json();
   const regions={
    tver:{label:"Тверская область",queries:["Тверская губерния список населённых мест","Тверская губерния памятная книжка","Тверская губерния исторические деревни"],bbox:[55.0,30.0,60.5,37.5]},
    moscow:{label:"Московская область и Московская губерния",queries:["Московская губерния список населённых мест","Московская губерния памятная книжка","Московская губерния исторические деревни"],bbox:[54.0,35.0,57.5,41.0]},
    rostov:{label:"Ростовская область и Область Войска Донского",queries:["Область Войска Донского список населённых мест","Донская область памятная книжка","Область Войска Донского станицы хутора"],bbox:[45.5,38.0,50.5,44.5]},
    vladivostok:{label:"Владивосток и Приморский край",queries:["Приморская область список населённых мест","Приморская область исторические поселения","Владивосток Приморье старые карты справочник"],bbox:[42.0,130.0,49.0,136.0]}
   };
   const region=regions[body.region];
   const area=String(body.area||"").trim().slice(0,120);
   if(!region||area.length<2)return json({error:"Укажи регион и название района или населённого пункта."},400,cors);

   const clueLabels={road:"старая дорога или развилка",water:"близость реки или водоёма",field:"необычные границы полей",yard:"следы дворов или группы построек",mill:"мельница или плотина",church:"церковь, часовня или кладбище",multi:"объект присутствует на ранней карте и отсутствует на поздней",relief:"террасы или изменения рельефа"};
   const clues=Array.isArray(body.clues)?body.clues.filter(x=>Object.prototype.hasOwnProperty.call(clueLabels,x)).slice(0,8):[];
   const terrain=body.terrain&&typeof body.terrain==="object"?{
    sampleCount:Math.max(0,Math.min(49,Number(body.terrain.sampleCount)||0)),
    minElevation:Number.isFinite(Number(body.terrain.minElevation))?Number(body.terrain.minElevation):null,
    maxElevation:Number.isFinite(Number(body.terrain.maxElevation))?Number(body.terrain.maxElevation):null,
    meanElevation:Number.isFinite(Number(body.terrain.meanElevation))?Number(body.terrain.meanElevation):null,
    reliefRange:Number.isFinite(Number(body.terrain.reliefRange))?Number(body.terrain.reliefRange):null,
    waterGridHits:Math.max(0,Math.min(25,Number(body.terrain.waterGridHits)||0)),
    waterGridTotal:25
   }:null;
   const satelliteCandidates=Array.isArray(body.satelliteCandidates)?body.satelliteCandidates.slice(0,12).map(x=>({
    confidence:Math.max(0,Math.min(1,Number(x.confidence)||0)),
    evidence:plain(x.evidence||"Визуальный кандидат без описания").slice(0,260)
   })): [];
   const searchTerms=region.queries.map(term=>area+" "+term);
   if(clues.includes("church"))searchTerms.push(area+" приход церковь церковный приход историческое описание");
   if(clues.includes("mill"))searchTerms.push(area+" мельница водяная мельница плотина переправа историческое описание");
   if(clues.includes("multi"))searchTerms.push(area+" исчезнувшие деревни старые населённые места исторические карты");
   const uniqueSearchTerms=[...new Set(searchTerms)].slice(0,6);
   const archiveBatches=await Promise.all(uniqueSearchTerms.map(async term=>{
    const [ia,gb]=await Promise.all([
     fetch("https://archive.org/advancedsearch.php?q="+encodeURIComponent("("+term+") AND mediatype:texts")+"&fl[]=identifier,title,description,year,date&rows=5&page=1&output=json").then(r=>r.ok?r.json():null).catch(()=>null),
     fetch("https://www.googleapis.com/books/v1/volumes?q="+encodeURIComponent(term)+"&maxResults=5&printType=books").then(r=>r.ok?r.json():null).catch(()=>null)
    ]);
    const found=[];
    for(const d of ia?.response?.docs||[])found.push({provider:"Internet Archive",title:d.title||d.identifier,description:plain(d.description||"Оцифрованное историческое издание."),date:d.year||d.date||"",url:"https://archive.org/details/"+encodeURIComponent(d.identifier)});
    for(const v of gb?.items||[]){const info=v.volumeInfo||{};found.push({provider:"Google Books",title:info.title||"Без названия",description:plain(info.description||"Библиографическая запись книги."),date:info.publishedDate||"",url:info.infoLink||("https://books.google.com/books?id="+encodeURIComponent(v.id))});}
    return found;
   }));

   // Historical and current map indexes are checked by name only. Coordinates are deliberately not returned.
   const [historicalMap,currentMap]=await Promise.all([
    searchOverpass("https://overpass-api.openhistoricalmap.org/api/interpreter",area,region.bbox,"OpenHistoricalMap"),
    searchOverpass("https://overpass-api.de/api/interpreter",area,region.bbox,"OpenStreetMap")
   ]);
   const all=[...archiveBatches.flat(),...historicalMap,...currentMap];
   const seen=new Set(),sources=[];
   for(const item of all){const key=item.provider+"|"+item.title+"|"+item.date;if(!seen.has(key)){seen.add(key);sources.push(item);}}
   const clueDescriptions=clues.map(x=>clueLabels[x]);
   const prompt=[
    "Ты историко-библиографический помощник. Отвечай по-русски.",
    "Не выдумывай названия деревень, документы, даты, архивные шифры или координаты.",
    "Отделяй подтверждённые сведения из найденных записей от предположений.",
    "Сопоставляй исторические записи OpenHistoricalMap с современными объектами OpenStreetMap только как подсказки: совпадение названия не доказывает, что это одно и то же поселение.",
    "Отсутствие результата в любом каталоге не доказывает, что поселения не существовало или исчезло.",
    "Сопоставляй независимые группы признаков: исторические записи и карты, спутниковые визуальные наблюдения, рельеф и водную сеть. Не складывай их механически в выдуманную вероятность.",
    "Цифровая модель высот описывает современную поверхность с ограниченной точностью; близость к современной реке не означает близость к историческому руслу. Ровная поверхность сама по себе не указывает на поселение.",
    "Спутниковые кандидаты получены локальной моделью компьютерного зрения и могут быть ошибочными. Описывай их как гипотезы, не подтверждай по ним возраст, назначение или историческое название.",
    "Разделяй результат на: подтверждённые записи, картографические совпадения, природный контекст, визуальные гипотезы, что проверить дальше и ограничения данных.",
    "Не указывай координаты, точные места для поиска находок или маршруты к археологическим объектам. Не предлагай копать на памятниках археологии или охраняемых территориях.",
    "Объясни, какие варианты названия, даты и административные изменения стоит проверить в официальных архивах.",
    "Регион: "+region.label,
    "Запрос: "+area,
    "Период: "+String(body.period||"не указан"),
    "Наблюдения пользователя на карте: "+(clueDescriptions.join(", ")||"не указаны"),
    "Данные цифровой модели рельефа для выделенной зоны (если есть): "+JSON.stringify(terrain),
    "Количество точек сетки с видимыми современными водными объектами: "+(terrain?terrain.waterGridHits+"/25":"нет данных"),
    "Результаты локального распознавания спутникового изображения (это визуальные гипотезы, не исторические факты): "+JSON.stringify(satelliteCandidates),
    "Выделенная зона на карте: "+(body.selectedZone?"да":"нет"),
    "Заметки пользователя: "+String(body.notes||"").slice(0,1000),
    "Найденные открытые записи (используй только их как фактическую основу):",
    JSON.stringify(sources.slice(0,24))
   ].join("\n\n");
   const result=await env.AI.run("@cf/google/gemma-4-26b-a4b-it",{messages:[{role:"system",content:"Ты аккуратный исследователь исторических источников. Не галлюцинируй факты и всегда обозначай ограничения источников."},{role:"user",content:prompt}],max_tokens:1300,temperature:0.2});
   const analysis=result?.response||result?.choices?.[0]?.message?.content||"Модель не вернула анализ.";
   return json({model:"Gemma 4 · Workers AI",analysis,sources:sources.slice(0,24),contextUsed:{clues:clues.length,terrain:Boolean(terrain&&terrain.sampleCount>=8),satelliteCandidates:satelliteCandidates.length,selectedZone:Boolean(body.selectedZone)},searched:{internetArchive:true,googleBooks:true,openHistoricalMap:true,openStreetMap:true}},200,cors);
  }catch(e){return json({error:"Ошибка обработки запроса: "+String(e.message||e).slice(0,180)},500,cors);}
 }
};
async function searchOverpass(endpoint,name,bbox,provider){
 try{
  const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&").replace(/"/g,'\\"');
  const [south,west,north,east]=bbox;
  const box=[south,west,north,east].join(",");
  const q='[out:json][timeout:20];(nwr["name"~"(?i)'+escaped+'"]('+box+');nwr["old_name"~"(?i)'+escaped+'"]('+box+');nwr["alt_name"~"(?i)'+escaped+'"]('+box+'););out tags;';
  const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded","User-Agent":"ArhivKopatelya/1.0"},body:"data="+encodeURIComponent(q)});
  if(!response.ok)return [];
  const data=await response.json();
  return (data.elements||[]).slice(0,10).map(el=>{
   const tags=el.tags||{},title=tags.name||tags.old_name||tags.alt_name||"Объект без названия";
   const start=tags.start_date||tags["start_date:edtf"]||"",end=tags.end_date||tags["end_date:edtf"]||"";
   const date=start||end?(start||"дата неизвестна")+" — "+(end||"конец не указан"):"Датировка не указана";
   const details=[tags.place,tags.historic,tags.description].filter(Boolean).join("; ");
   return {provider,title:plain(title),description:plain((details?details+". ":"")+(provider==="OpenHistoricalMap"?"Историческая картографическая запись; её полнота зависит от покрытия карты.":"Современная картографическая запись с похожим названием; тождество историческому поселению не установлено.")),date,url:provider==="OpenHistoricalMap"?"https://www.openhistoricalmap.org/":"https://www.openstreetmap.org/"};
  });
 }catch{return [];}
}
function plain(value){return String(Array.isArray(value)?value.join(" "):value).replace(/<[^>]*>/g," ").replace(/\s+/g," ").slice(0,700);}
function json(data,status,headers){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...headers}});}
