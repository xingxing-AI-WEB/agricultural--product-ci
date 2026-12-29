# 乡善集 · 后端服务镜像
# 构建：docker build -t xiangzhu-server:1.0.0 ./server
# 运行：见 docker-compose.yml / docs/运维手册.md
#
# 设计要点：
#   - 两阶段：依赖层独立缓存，业务代码变更不会重装 node_modules
#   - 不把 .env / backups / data / logs 打进镜像（密钥与数据必须外挂）
#   - 非 root 运行（node 镜像自带 node 用户）
#   - HEALTHCHECK 用 Node 内置 http，不依赖 curl/wget，alpine 也跑得动

FROM node:22-alpine AS deps
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    DB_DRIVER=mysql \
    TZ=Asia/Shanghai \
    XZ_ASSET_DIR=/app/wx-app/assets

# mysql-client：tools/backup_db.js 优先用 mysqldump；tzdata 保证日志时间正确
RUN apk add --no-cache mysql-client tzdata

COPY --from=deps /app/node_modules ./node_modules
COPY server/package.json ./
COPY server/src ./src
COPY server/tools ./tools
COPY server/sql ./sql
COPY server/scripts ./scripts
COPY server/.env.example ./.env.example
COPY wx-app/assets ./wx-app/assets

RUN mkdir -p backups data logs admin/dist && chown -R node:node /app
USER node
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const p=Number(process.env.PORT||8080);require('http').get({host:'127.0.0.1',port:p,path:'/api/health',family:4,timeout:4000},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>{try{process.exit(r.statusCode===200&&JSON.parse(b).code===0?0:1)}catch(e){process.exit(1)}})}).on('error',()=>process.exit(1))"

CMD ["node", "src/app.js"]
