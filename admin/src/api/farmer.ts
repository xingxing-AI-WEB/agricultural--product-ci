import { get, post, postRaw } from '@/utils/request'
import { uploadVideoChunked } from '@/utils/uploadChunk'
import type { MerchantAccountView, PageResult } from './types'

export interface FarmerListItem {
  id: number
  name: string
  /** 璁ら鍟嗗鐨勫皬绋嬪簭 userId锛?=鏈棰嗭紝浜屾湡鍏ラ┗鐮佹満鍒讹級 */
  userId?: number
  region: string
  disabilityType: string
  disabilityLevel?: number
  disabilityText?: string
  /** 缁忚惀绫诲瀷宸插垹闄わ紱瀛楁淇濈暀绌轰覆鍏煎鏃ф帴鍙?*/
  manageType?: string
  goodsCount: number
  incomeFen: number
  certStatus: number
  submitTime: string
  auditTime: string
  auditReason: string
  /** 瀹為檯瀛樺湪鐨勬潗鏂欑被鍨嬶紙id_card_front / id_card_back / ...锛夛紱绌烘暟缁?娌℃湁鍙煡鐪嬫潗鏂?*/
  materialTypes?: string[]
  /** 缁戝畾璇ュ啘鎴风殑灏忕▼搴?userId锛?0 琛ㄧず杩欎釜寰俊鍙峰凡缁忚棰嗕簡杩欏鍐滄埛 */
  boundUserId?: number
  /** 鏄惁宸叉湁闂ㄥ簵銆傚凡璁よ瘉浣嗘棤闂ㄥ簵 = 寮傚父鎬侊紝C 绔細鏄剧ず銆屽晢瀹惰祫鏂欏緟纭銆?*/
  hasShop?: boolean
}

export interface FarmerSummary {
  total: number
  villageCount: number
  certified: number
  certRate: number
  incomeTotalFen: number
  avgIncomeFen: number
  pending: number
}

export interface FarmerDetail extends FarmerListItem {
  phone: string
  materialDeleted: boolean
  materialCount: number
  materialTypes: string[]
  /** 鍔犲伐椋熷搧璧勮川瀛樻。锛堝惈鍏ラ┗鏉愭枡杞。涓庡晢瀹跺晢鍝侀〉涓婁紶锛岃瘉浠跺彿宸茶劚鏁忥級 */
  qualifications: {
    qualificationId: number
    typeCode: string
    typeLabel: string
    certificateNo: string
    issuer: string
    validFrom: string
    validTo: string
    status: 'pending' | 'approved' | 'rejected' | 'expired'
    statusText: string
    fileName: string
    /** 鍘熷浘鍦板潃锛氫粎 farmer:material:view 璐﹀彿涓嬪彂锛屽惁鍒欎负绌?*/
    fileUrl: string
    /** 鏃犳潗鏂欐煡鐪嬫潈闄愭椂涓?true锛坒ileUrl 宸茶鏈嶅姟绔殣鍘伙級 */
    fileUrlHidden?: boolean
    source: string
    createTime: string
  }[]
  goods: { id: number; name: string; priceFen: number; stock: number; status: number }[]
  incomeList: {
    orderNo: string
    date: string
    incomeFen: number
    entryType: string
    settleStatus: number
    settleStatusText: string
  }[]
}

export interface ExportPayload {
  filename: string
  header: string[]
  rows: (string | number)[][]
}

export const farmerApi = {
  list: (params: Record<string, unknown>) => get<PageResult<FarmerListItem>>('/admin/farmer/list', params),
  summary: () => get<FarmerSummary>('/admin/farmer/summary'),
  detail: (farmerId: number) => get<FarmerDetail>('/admin/farmer/detail', { farmerId }),
  /** 璁よ瘉瀹℃牳锛坮esult: 1 閫氳繃 / 2 椹冲洖锛夈€傞€氳繃鏃舵湇鍔＄鍚屾寮€閫氬晢瀹跺悗鍙拌处鍙?*/
  audit: (data: { farmerId: number; result: 1 | 2; reason: string }) =>
    post<{ farmerId: number; certStatus: number; merchantAccount: MerchantAccountView | null }>(
      '/admin/farmer/audit', data as unknown as Record<string, unknown>),
  material: (farmerId: number, type: string, silent = false) =>
    get<{ type: string; name: string; url: string }>('/admin/farmer/material', { farmerId, type }, silent),
  /** 鍔犲伐椋熷搧璧勮川鍘熷浘锛氱偣寮€鏃舵湇鍔＄钀芥潗鏂欒闂棩蹇?*/
  qualificationMaterial: (qualificationId: number) =>
    get<{ type: string; name: string; url: string }>('/admin/farmer/qualification/material', { qualificationId }),
  /** 鍔犲伐椋熷搧璧勮川澶嶆牳锛坮esult: 1 閫氳繃 / 2 椹冲洖锛夛紝閫氳繃鍚庡晢鍝佹墠鍙笂鏋?*/
  auditQualification: (data: { qualificationId: number; result: 1 | 2; reason?: string }) =>
    post<FarmerDetail['qualifications'][number]>('/admin/farmer/qualification/audit', data),
  exportList: () => get<ExportPayload>('/admin/farmer/export'),
  /** 鎷夊綋鍓嶆晠浜嬫枃妗堬紙璇︽儏鎺ュ彛涓嶈繑鍥?story锛岀紪杈戝脊绐楀崟鐙彇锛?*/
  getStory: (farmerId: number) => get<{ farmerId: number; story: string }>('/admin/farmer/story', { farmerId }),
  /** 浠ｇ紪杈戞晠浜嬫枃妗堬紙F 鎵规浠ｅ彂甯冿級锛氬啓鍏?farmers.story锛孋 绔晠浜嬫祦鐩存帴娑堣垂 */
  saveStory: (data: { farmerId: number; story: string }) =>
    post<{ farmerId: number; story: string }>('/admin/farmer/story', data),
  /** 浠ｅ缓鍟嗗妗ｆ锛堜簩鏈燂級锛氳繑鍥?6 浣嶅叆椹荤爜渚涘晢瀹跺皬绋嬪簭杈撶爜璁ら锛屽悓鏃跺紑閫氬悗鍙板伐鍙?*/
  create: (data: { name: string; contactName: string; phone: string; regionText?: string; disabilityType?: string; disabilityLevel?: number; story?: string }) =>
    post<{ farmerId: number; name: string; enrollCode: string; shopId?: number; merchantAccount: MerchantAccountView }>(
      '/admin/farmer/create', data),
  /** 閲嶇疆鍏ラ┗鐮侊紙clearOwner=1 鍚屾椂瑙ｇ粦鍘熻棰嗕汉锛?*/
  enrollReset: (data: { farmerId: number; clearOwner?: number }) =>
    post<{ farmerId: number; enrollCode: string; unbound: boolean }>('/admin/farmer/enroll-reset', data),
}

/* ---------------- 鏁呬簨瑙嗛 ---------------- */

/*
 * 2026-11-26锛堝緟鍔?鈶★級锛氭浘绉婚櫎 farmerVideoApi锛坲pload + save锛夈€?
 *
 * 鍘熷洜锛氬畠鎸囧悜鏃ч摼璺?`POST /admin/upload/video` + `POST /admin/farmer/video`锛?
 * 鐩存帴鎶婂湴鍧€鍐欒繘 farmers.video_url锛岀粫寮€杞爜闃熷垪涓庣姸鎬佹満鈥斺€旀槸銆岀姸鎬佷笉涓€鑷淬€嶇殑
 * 鍓╀綑鏉ユ簮銆備笖缁忓叏閲忔绱紝璇?API 瀹氫箟鍚?*鏃犱换浣曡皟鐢ㄦ柟**锛堟晠浜嬭棰戞棭宸茬粺涓€璧?
 * `api/storyVideo.ts`锛夛紝灞炰簬姝讳唬鐮併€?
 *
 * 鍚庣涓や釜鏃ф帴鍙ｄ粛淇濈暀锛堟棫鑴氭湰/鏈崌绾у鎴风杩樺湪璋冿級锛屼絾鍐呴儴宸叉敹鏁涘埌
 * story_videos锛氬啓 farmers 鎶曞奖鐨勫悓鏃朵細鍒涘缓/澶嶇敤涓€鏉?story_videos 璁板綍锛?
 * 涓嶅啀浜х敓銆屽彧鏈?farmers 鏈夈€乻tory_videos 娌℃湁銆嶇殑瀛ゅ効瑙嗛銆?
 * 鍓嶇涓嶅簲鍐嶆柊澧炲鏃ф帴鍙ｇ殑璋冪敤锛涙柊浠ｇ爜涓€寰嬭蛋 storyVideoApi銆?
 *
 * 2026-11-30 鍚堝苟璇存槑锛坒eat/arch-m1m2 鈫?d-wip锛夛細瑙嗛 v2 钀藉湴鍚?
 * `views/farmer/detail.vue` 閲嶆柊浣跨敤 farmerVideoApi锛坲ploadChunked 鍒嗙墖涓婁紶 +
 * save 鎸傝浇锛夛紝鏈?API 涓嶅啀鏄浠ｇ爜锛屾晠浠?d-wip 鎭㈠锛泆ploadChunked 璧?
 * `utils/uploadChunk.ts` 鐨勬柇鐐圭画浼犻摼璺紝涓庝笂闈㈢殑鏁村潡 upload 鏈€缁?URL 鍙ｅ緞涓€鑷淬€?
 */

export interface FarmerVideoConfig {
  farmerId: number
  /** /uploads/xxx.mp4锛岀浉瀵硅矾寰勶紝鍚勭鑷鎷煎煙鍚?*/
  videoUrl: string
  /** 鍙┖锛氱暀绌哄洖钀藉埌棣栦釜鍦ㄥ敭鍟嗗搧涓诲浘 */
  videoPoster: string
  videoDurationSec: number
}

export const farmerVideoApi = {
  /**
   * raw 鐩翠紶 mp4锛堟湇鍔＄浠呮敹 mp4銆佷笂闄?120MB锛夛紝杩斿洖 /uploads/xxx.mp4銆?
   * opts锛歰nProgress 涓婁紶杩涘害閫忎紶 / signal 鍙栨秷涓婁紶锛堜腑鏂笉绠楀け璐ワ級銆?
   */
  upload: (
    name: string,
    file: File,
    opts?: { onProgress?: (pct: number, loaded: number, total: number) => void; signal?: AbortSignal },
  ) =>
    postRaw<{ url: string; bytes: number }>('/admin/upload/video', { name }, file, {
      onProgress: opts?.onProgress,
      signal: opts?.signal,
      // 120MB 鍦ㄦ參缃?120s 蹇呯劧璇潃锛氱粰鍒?5 鍒嗛挓锛岄厤鍚堣繘搴︽潯 + 鍙彇娑?+ 澶辫触鑷姩閲嶈瘯
      timeoutMs: 300000,
    }),
  /** 鎶婁笂浼犲ソ鐨勮棰戞寕鍒板啘鎴凤紝灏忕▼搴忛椤垫晠浜嬫祦鍗虫椂鐢熸晥 */
  /**
   * 鍒嗙墖涓婁紶锛堟柇鐐圭画浼狅級锛?20MB 澶ф枃浠惰蛋杩欐潯锛屽け璐ュ彧閲嶄紶缂虹殑鐗囥€?
   * 瀵瑰簲鏈嶅姟绔?`server/src/uploadChunked.js`锛岃 `utils/uploadChunk.ts`銆?
   * 灏忔枃浠?鑰侀摼璺粛鍙敤涓婇潰鐨?`upload` 鏁村潡鐩翠紶锛屼袱鏉¤矾寰勬渶缁?URL 鍙ｅ緞涓€鑷淬€?
   */
  uploadChunked: (opts: {
    name: string
    file: Blob
    onProgress?: (pct: number, loaded: number, total: number) => void
    signal?: AbortSignal
    uploadId?: string
  }) => uploadVideoChunked(opts),

  save: (data: FarmerVideoConfig) =>
    post<FarmerVideoConfig>('/admin/farmer/video', data as unknown as Record<string, unknown>),
}
