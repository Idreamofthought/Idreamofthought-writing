// Draft publication: create new GitHub refs; never update the live branch.
const repository = 'Idreamofthought/Idreamofthought-writing';
const apiRoot = 'https://api.github.com/repos/' + repository;
const githubRoot = 'https://github.com/' + repository;
const base = 'main';

export async function createArticleDraft(input, branches, {
 token = process.env.PUBLISHING_GITHUB_TOKEN,
 fetchImpl = globalThis.fetch
} = {}) {
 const {title,body,date,language,branch,confirmPublicDraft}=input||{};
 if(confirmPublicDraft!==true)throw Error('Confirm that the draft will be visible on public GitHub.');
 if(typeof title!=='string'||!title.trim()||title.length>200||typeof body!=='string'||!body.trim()||body.length>200000||typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!['en','fr'].includes(language)||!branches.includes(branch))throw Error('Invalid article fields');
 const parsedDate=new Date(date);
 if(!Number.isFinite(parsedDate.getTime())||parsedDate.toISOString().slice(0,10)!==date)throw Error('Enter a valid publication date.');
 const slug=title.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,100).replace(/-$/,'');
 if(!slug)throw Error('Title needs letters or numbers');
 if(!token)throw Error('Publishing token is not configured');
 async function gh(path, method='GET', data) {
  let response;
  try {
   response=await fetchImpl(apiRoot+path,{
    method,
    headers:{
     Authorization:'Bearer '+token,
     Accept:'application/vnd.github+json',
     'X-GitHub-Api-Version':'2022-11-28',
     ...(data===undefined?{}:{'Content-Type':'application/json'})
    },
    signal:AbortSignal.timeout(10000),
    redirect:'error',
    ...(data===undefined?{}:{body:JSON.stringify(data)})
   });
  } catch {
   throw Error('Could not reach GitHub. Check before trying again.');
  }
  if(!response.ok)throw Error('GitHub rejected the request (HTTP '+response.status+').');
  return response.json();
 }
 const ref=await gh('/git/ref/heads/'+base);
 const parent=ref.object.sha;
 const commit=await gh('/git/commits/'+parent);
 const catalog=await gh('/contents/tree-leaf-catalog.js?ref='+encodeURIComponent(parent));
 const old=Buffer.from(catalog.content,'base64').toString('utf8');
 const source='writing/opinions/'+slug+'.html';if(old.includes('"slug":"'+slug+'"')||old.includes(source))throw Error('Article already exists; choose a different title');
 const marker='export const TREE_LEAVES = [';if(!old.includes(marker))throw Error('Catalogue format changed');
 const entry={title:title.trim(),branch,category:'Article',slug,source,published:date};
 const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
 const format=s=>esc(s).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/\*([^*]+)\*/g,'<em>$1</em>');
 const url='/tree/leaves/'+branch+'/'+slug+'.html';
 const html='<!doctype html><html lang="'+language+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+' | I Dream of Thought</title><link rel="canonical" href="https://www.idreamofthought.org'+url+'"><link rel="stylesheet" href="/nav.css"><link rel="stylesheet" href="/writing/css/ambience-writing.css"></head><body><nav class="idot-topnav"><a href="/">I Dream of Thought</a><a href="/tree/">Tree</a></nav><main class="container" style="max-width:760px"><article><h1>'+esc(title)+'</h1><p>'+esc(date)+' — Richard Jenkins</p>'+body.trim().split(/\n\s*\n/).map(p=>p.startsWith('## ')?'<h2>'+format(p.slice(3))+'</h2>':'<p>'+format(p).replaceAll('\n','<br>')+'</p>').join('\n')+'</article></main></body></html>';
 const tree=await gh('/git/trees','POST',{base_tree:commit.tree.sha,tree:[{path:'public/'+source,mode:'100644',type:'blob',content:html},{path:'tree-leaf-catalog.js',mode:'100644',type:'blob',content:old.replace(marker,marker+'\n  '+JSON.stringify(entry)+',')}]});
 const next=await gh('/git/commits','POST',{message:'Draft article: '+title.trim(),tree:tree.sha,parents:[parent]});
 const draftBranch='studio/draft-'+slug;
 const draftBranchUrl=githubRoot+'/tree/'+draftBranch;
 try {
  await gh('/git/refs','POST',{ref:'refs/heads/'+draftBranch,sha:next.sha});
 } catch {
  // The write may have succeeded before a timeout, or the branch may pre-exist.
  // Never overwrite or delete it on retry.
  throw Object.assign(Error('Draft branch could not be confirmed. Check GitHub for an existing draft before retrying.'),{draftBranchUrl});
 }
 let pullRequest;
 try {
  pullRequest=await gh('/pulls','POST',{
   title:'Draft article: '+title.trim(),head:draftBranch,base,draft:true,
   body:'Created in Publishing Studio. Review the article and catalogue change before marking it ready. The website is unchanged until merge and deployment.'
  });
 } catch {
  throw Object.assign(Error('The branch was saved, but the draft pull request could not be confirmed. Check GitHub before retrying.'),{draftBranchUrl});
 }
 if(!Number.isSafeInteger(pullRequest.number)||pullRequest.number<1||pullRequest.draft!==true){
  throw Object.assign(Error('The branch was saved, but GitHub did not confirm a draft pull request.'),{draftBranchUrl});
 }
 return {pullRequestUrl:githubRoot+'/pull/'+pullRequest.number,draftBranchUrl,articlePath:url};
}
