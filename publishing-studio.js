// Atomic GitHub publication: no writes to the ephemeral hosting filesystem.
export async function publishArticle(input, branches) {
 const {title,body,date,language,branch}=input||{};
 if(typeof title!=='string'||!title.trim()||title.length>200||typeof body!=='string'||!body.trim()||body.length>200000||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!['en','fr'].includes(language)||!branches.includes(branch))throw Error('Invalid article fields');
 const slug=title.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,100);
 if(!slug)throw Error('Title needs letters or numbers');
 const token=process.env.PUBLISHING_GITHUB_TOKEN;if(!token)throw Error('Publishing token is not configured');
 const root='https://api.github.com/repos/Idreamofthought/Idreamofthought-writing';
 async function gh(p,method='GET',data){const r=await fetch(root+p,{method,headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},...(data?{body:JSON.stringify(data),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','Content-Type':'application/json','X-GitHub-Api-Version':'2022-11-28'}}:{})});if(!r.ok)throw Error('GitHub '+method+' '+p+' failed: '+r.status);return r.json()}
 const ref=await gh('/git/ref/heads/main');const parent=ref.object.sha;const commit=await gh('/git/commits/'+parent);
 const catalog=await gh('/contents/tree-leaf-catalog.js?ref='+parent);const old=Buffer.from(catalog.content,'base64').toString('utf8');
 const source='writing/opinions/'+slug+'.html';if(old.includes('"slug":"'+slug+'"')||old.includes(source))throw Error('Article already exists; choose a different title');
 const marker='export const TREE_LEAVES = [';if(!old.includes(marker))throw Error('Catalogue format changed');
 const entry={title:title.trim(),branch,category:'Article',slug,source,published:date};
 const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
 const format=s=>esc(s).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/\*([^*]+)\*/g,'<em>$1</em>');
 const url='/tree/leaves/'+branch+'/'+slug+'.html';
 const html='<!doctype html><html lang="'+language+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+' | I Dream of Thought</title><link rel="canonical" href="https://www.idreamofthought.org'+url+'"><link rel="stylesheet" href="/nav.css"><link rel="stylesheet" href="/writing/css/ambience-writing.css"></head><body><nav class="idot-topnav"><a href="/">I Dream of Thought</a><a href="/tree/">Tree</a></nav><main class="container" style="max-width:760px"><article><h1>'+esc(title)+'</h1><p>'+esc(date)+' — Richard Jenkins</p>'+body.trim().split(/\n\s*\n/).map(p=>p.startsWith('## ')?'<h2>'+format(p.slice(3))+'</h2>':'<p>'+format(p).replaceAll('\n','<br>')+'</p>').join('\n')+'</article></main></body></html>';
 const tree=await gh('/git/trees','POST',{base_tree:commit.tree.sha,tree:[{path:'public/'+source,mode:'100644',type:'blob',content:html},{path:'tree-leaf-catalog.js',mode:'100644',type:'blob',content:old.replace(marker,marker+'\n  '+JSON.stringify(entry)+',')}]});
 const next=await gh('/git/commits','POST',{message:'Publish '+title,tree:tree.sha,parents:[parent]});await gh('/git/refs/heads/main','PATCH',{sha:next.sha,force:false});return {commit:next.sha,url};
}
