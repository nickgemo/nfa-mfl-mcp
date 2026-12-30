import {build} from 'esbuild';
// This target never reads the Node CLI's config or writes its disk cache.
await build({
  entryPoints:['worker/server.mjs'], outfile:'dist/server/index.js',
  platform:'browser', format:'esm', target:'es2022', bundle:true, minify:true,
  plugins:[{name:'no-local-files',setup(b){
    b.onResolve({filter:/^node:(os|path|fs)$/}, ({path})=>({path,namespace:'worker'}));
    b.onLoad({filter:/.*/,namespace:'worker'}, ({path})=>({contents:
      path==='node:os' ? 'export default {homedir:()=>""}' :
      path==='node:path' ? 'export default {join:(...parts)=>parts.join("/")}' :
      'export default {existsSync:()=>false}'
    }));
  }}],
});
