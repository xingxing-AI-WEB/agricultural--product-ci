# P2-20 Nginx 超时与真实上传验证（2026-12-31）

## 配置

- 生产 Nginx：`/etc/nginx/conf.d/xiangzhu.conf`
- `proxy_read_timeout 600s`
- `proxy_send_timeout 600s`
- 备份：`/root/xiangzhu-nginx.conf.bak.20261231`
- `nginx -t`：PASS
- `nginx -s reload` 后：
  - direct `/api/health`：200
  - public HTTPS `/api/health`：200

## 真实上传

通过公网 HTTPS 经 Nginx 上传 1×1 PNG 到运营端图片上传接口：

```text
POST /api/admin/upload/image?scene=goods&ext=png&name=p2-20-upload-smoke.png
```

结果：

```text
upload_http=200
{"code":0,"message":"ok","data":{"url":"https://xsj.xingxingjob.com/api/media?key=images%2Fgoods-1798680899258-1984.png"}}
```

- 使用短时 admin token，token 未输出
- 上传对象为 1×1 PNG，位于生产媒体存储；对象 key 已记录
- 证据：`.scratch/prod-nginx-timeout.log`、`.scratch/prod-upload-smoke.log`
