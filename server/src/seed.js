/**
 * 初始数据（首次启动写入 data/db.json）
 *
 * 说明：
 * - 图片字段沿用小程序包内路径（/assets/images/xxx.jpg），这样切到真实后端后小程序视觉不变；
 *   生产环境应替换为 CDN 绝对地址。
 * - 农户的身份证号 / 残疾证号**只存在于服务端**，C 端接口一律不下发（见 routes/mp.farmer.js）。
 */

const productCatalog = require('./productCatalog');
const bannedWords = require('./bannedWords');

const IMG = {
  banner1: '/assets/images/banner-1.jpg',
  banner2: '/assets/images/banner-2.jpg',
  charity1: '/assets/images/charity-1.jpg',
  charity2: '/assets/images/charity-2.jpg',
  catVeg: '/assets/images/cat-veg.jpg',
  catFruit: '/assets/images/cat-fruit.jpg',
  catGrain: '/assets/images/cat-grain.jpg',
  catEgg: '/assets/images/cat-egg.jpg',
  catDry: '/assets/images/cat-dry.jpg',
  catHoney: '/assets/images/cat-honey.jpg',
  catHand: '/assets/images/cat-hand.jpg',
  tomato: '/assets/images/goods-tomato.jpg',
  greens: '/assets/images/goods-greens.jpg',
  apple: '/assets/images/goods-apple.jpg',
  rice: '/assets/images/goods-rice.jpg',
  eggs: '/assets/images/goods-eggs.jpg',
  fungus: '/assets/images/goods-fungus.jpg',
  honey: '/assets/images/goods-honey.jpg',
  basket: '/assets/images/goods-basket.jpg',
};

const CATEGORIES = [
  { categoryKey: 'veg', name: '时令蔬菜', heroImage: IMG.catVeg, sort: 1 },
  { categoryKey: 'fruit', name: '新鲜水果', heroImage: IMG.catFruit, sort: 2 },
  { categoryKey: 'grain', name: '生态粮油', heroImage: IMG.catGrain, sort: 3 },
  { categoryKey: 'egg', name: '散养禽蛋', heroImage: IMG.catEgg, sort: 4 },
  { categoryKey: 'dry', name: '山野干货', heroImage: IMG.catDry, sort: 5 },
  { categoryKey: 'honey', name: '天然蜂蜜', heroImage: IMG.catHoney, sort: 6 },
  { categoryKey: 'hand', name: '手作工艺', heroImage: IMG.catHand, sort: 7 },
];

/** 农户（phone / idCardNo / disabilityCardNo 仅服务端留存，C 端脱敏下发） */
const FARMERS = [
  { farmerId: 1, name: '李大哥家庭农场', region: '湖南湘西', village: '十八洞村', regionFull: '湖南湘西·十八洞村', disabilityType: '肢体', businessType: '种植', certStatus: 1, incomeTotal: 3865000, phone: '13877218899', idCardNo: '433101198001018899', disabilityCardNo: 'CJ43010000001', story: '李大哥因工致残后回乡务农，把自家山坡地改造成有机菜园。如今他带着村里 6 户残疾人家庭一起种菜，订单收益直接打进每户的账户。' },
  { farmerId: 2, name: '王阿姨蔬菜基地', region: '江西赣州', village: '潭头村', regionFull: '江西赣州·潭头村', disabilityType: '听力', businessType: '种植', certStatus: 1, incomeTotal: 2748000, phone: '13866112345', idCardNo: '360702198203044321', disabilityCardNo: 'CJ36070000002', story: '王阿姨听力不便，靠着一手好菜园把两个女儿送出大山。她的菜心清晨现摘，当天发出。' },
  { farmerId: 3, name: '赵大叔果园', region: '陕西延安', village: '梁家河村', regionFull: '陕西延安·梁家河村', disabilityType: '言语', businessType: '种植', certStatus: 1, incomeTotal: 2210000, phone: '13611447788', idCardNo: '610602197805126655', disabilityCardNo: 'CJ61060000003', story: '赵大叔说不了话，但种出的苹果又脆又甜。他把果园当作自己的语言，用果实和顾客交流。' },
  { farmerId: 4, name: '陈大哥合作社', region: '黑龙江五常', village: '民乐村', regionFull: '黑龙江五常·民乐村', disabilityType: '肢体', businessType: '种植', certStatus: 1, incomeTotal: 1965000, phone: '13904561234', idCardNo: '230184197711220011', disabilityCardNo: 'CJ23010000004', story: '陈大哥联合 12 户残疾人家庭成立合作社，种五常稻花香，从育秧到碾米全程自己盯。' },
  { farmerId: 5, name: '刘姐生态养殖场', region: '河南信阳', village: '郝堂村', regionFull: '河南信阳·郝堂村', disabilityType: '视力', businessType: '养殖', certStatus: 1, incomeTotal: 1652000, phone: '13703769988', idCardNo: '411502198409093344', disabilityCardNo: 'CJ41150000005', story: '刘姐视力受损，却记得住每一只鸡的叫声。她在林下散养土鸡，鸡蛋当天捡当天发。' },
  { farmerId: 6, name: '孙叔山货坊', region: '云南昭通', village: '洒渔村', regionFull: '云南昭通·洒渔村', disabilityType: '肢体', businessType: '加工', certStatus: 0, incomeTotal: 1387000, phone: '13087885566', idCardNo: '530602197004211122', disabilityCardNo: 'CJ53060000006', story: '孙叔拄着拐杖上山收木耳、采香菇，回来自家晾晒分装，把山里的味道送到城里。' },
  { farmerId: 7, name: '周叔养蜂场', region: '湖北神农架', village: '红举村', regionFull: '湖北神农架·红举村', disabilityType: '听力', businessType: '养殖', certStatus: 1, incomeTotal: 1124000, phone: '13627198877', idCardNo: '429021196903155533', disabilityCardNo: 'CJ42900000007', story: '周叔在神农架林区放蜂三十多年，一年只取一次蜜，蜜色深、味道醇。' },
  { farmerId: 8, name: '张大姐竹编工坊', region: '四川青神', village: '兰沟村', regionFull: '四川青神·兰沟村', disabilityType: '肢体', businessType: '手作', certStatus: 1, incomeTotal: 986000, phone: '13508337766', idCardNo: '511425198812016677', disabilityCardNo: 'CJ51140000008', story: '张大姐双腿不便，坐在工作台前编竹编已有二十年。每一只竹篮都出自她一个人之手。' },
  // 15–18 批次 G：4 位真实故事视频供货人（2026-10-29 由肖作龙提供 4 条竖版视频，
  // 档案按视频转写与画面信息整理；videoUrl/videoPoster/videoDurationSec 由运营端
  // 「故事视频」上传链路写入，不进 seed —— 保持上传即生效的真实路径）
  { farmerId: 15, name: '土家秀妈小灶', region: '湖北恩施', village: '枫香坡村', regionFull: '湖北恩施·枫香坡村', disabilityType: '视力', businessType: '加工', certStatus: 1, incomeTotal: 320000, phone: '13899910001', idCardNo: '422801197001010011', disabilityCardNo: 'CJ42280000015', story: '妈妈 3 岁因病失明，凌晨四点摸黑砍柴、生火做饭，一家十五口人的饭都出自她的手。5 岁学会扫地，8 岁洗衣，10 岁掌勺。她没穿过一双合脚的鞋，却把一锅土家腊味焖饭做到了十里八乡有名。' },
  { farmerId: 16, name: '单手强哥农家院', region: '湖南怀化', village: '楠木桥村', regionFull: '湖南怀化·楠木桥村', disabilityType: '肢体', businessType: '养殖', certStatus: 1, incomeTotal: 260000, phone: '13899910002', idCardNo: '431201198502020022', disabilityCardNo: 'CJ43120000016', story: '他只有一只完好的手：会洗衣、会做饭，还自己做了割猪草的工具。他说不要低估任何一个人——猪圈里的猪、地里的番薯、院里的鸡鸭，都是他一手操持出来的。' },
  { farmerId: 17, name: '阿远花生铺', region: '河南南阳', village: '黄庄村', regionFull: '河南南阳·黄庄村', disabilityType: '肢体', businessType: '种植', certStatus: 1, incomeTotal: 180000, phone: '13899910003', idCardNo: '411301199003030033', disabilityCardNo: 'CJ41130000017', story: '阿远的双腿使不上力，蹲下就站不起来，却背得起一筐几十斤的花生。村巷坡道他手脚并用一步一步爬，把地里的收成背回家、再背出大山。残疾只是一种状态，追梦的那股劲他不输任何人。' },
  { farmerId: 18, name: '无腿小军家庭农场', region: '山东临沂', village: '代庄村', regionFull: '山东临沂·代庄村', disabilityType: '肢体', businessType: '种植', certStatus: 1, incomeTotal: 210000, phone: '13899910004', idCardNo: '371301198804040044', disabilityCardNo: 'CJ37130000018', story: '小军身无双腿，手刨希望。别人靠脚行走，他靠双手扎根这片土地：春种秋收，沙地红薯从藤到果都是他伏在地里一点点刨出来的。脚下无长路，掌心有力量——不求同情，只靠自己。' },
  // 19–22 城市社区店主：9–12 号店原来 farmerId=0（门店自营），爱心页是空态。
  // 平台口径是「商家 = 助残农户」，纯社区店也必须有农户主体，于是给 4 家店各配
  // 一位住在店附近的残疾人店主（店 ↔ 农户 1:1）。店名保持原样 —— 门店招牌是
  // 平台审核过的品牌信息（LBS 演示、代理归属、结算台账都按店名对齐），
  // 店主身份体现在农户档案里，不靠改店名表达。
  { farmerId: 19, name: '何姐果品行', region: '湖南长沙', village: '麓山南路社区', regionFull: '湖南长沙·麓山南路社区', disabilityType: '肢体', businessType: '种植', certStatus: 1, incomeTotal: 268000, phone: '13899910005', idCardNo: '430104197901010019', disabilityCardNo: 'CJ43010000019', story: '何姐的右手在那场工厂事故后没能保住。她在麓山南路口支起第一个水果摊时，只有三箱脐橙和一块手写价签。十二年过去，摊位变成了店面，她还带着同小区的两位残疾人一起守店——果子要现摘现发，人要自食其力。' },
  { farmerId: 20, name: '彭哥豆坊', region: '湖南长沙', village: '金星中路社区', regionFull: '湖南长沙·金星中路社区', disabilityType: '视力', businessType: '加工', certStatus: 1, incomeTotal: 156000, phone: '13899910006', idCardNo: '430104198203150020', disabilityCardNo: 'CJ43010000020', story: '彭哥的视力一年不如一年，磨豆子却从没停过。凌晨三点泡豆、五点开磨，一锅豆浆滤三遍——他看不见浓度，就靠听声、闻香、摸温度。街坊说，金星的早晨是从他这一锅豆香开始的。' },
  { farmerId: 21, name: '唐婶农家蛋铺', region: '湖南长沙', village: '梅溪湖社区', regionFull: '湖南长沙·梅溪湖社区', disabilityType: '听力', businessType: '养殖', certStatus: 1, incomeTotal: 214000, phone: '13899910007', idCardNo: '430104197506200021', disabilityCardNo: 'CJ43010000021', story: '唐婶听不见鸡叫，却知道哪只鸡今天要下蛋。她在梅溪湖边租了半亩林地散养土鸡，鸡粪还田种西红柿。顾客说她的鸡蛋蛋黄能立起来——她笑着摆手，只说自己起得比鸡早。' },
  { farmerId: 22, name: '蒋叔瓜果摊', region: '湖南长沙', village: '观沙岭社区', regionFull: '湖南长沙·观沙岭社区', disabilityType: '肢体', businessType: '种植', certStatus: 1, incomeTotal: 192000, phone: '13899910008', idCardNo: '430104196911080022', disabilityCardNo: 'CJ43010000022', story: '蒋叔的左腿是小儿麻痹留下的，搬一箱西瓜要分两次。他在观沙岭摆摊十八年，挑瓜只用一只手拍——拍三下、听回声，从没失手。三伏天最热的时候，他给路过的环卫工留着一桶凉茶。' },
  /*
   * 23 / 24：给「待审核门店」（shop 13）与「缺坐标门店」（shop 14）配的农户主体。
   * 跨端一致性（2026-11-03）：农户即商家 —— 每一家店都必须有且只有一个农户，
   * 这两家此前是种子里仅存的「有店无农户」，会让新装环境一上来就在 R31 上命中。
   */
  { farmerId: 23, name: '杨姐鲜果篮', region: '湖南长沙', village: '洋湖街道社区', regionFull: '湖南长沙·洋湖街道社区', disabilityType: '肢体', businessType: '种植', certStatus: 0, incomeTotal: 86000, phone: '13899910009', idCardNo: '430104198506060023', disabilityCardNo: 'CJ43010000023', story: '杨姐出过一次车祸，右腿落下残疾，走远路要歇好几回。她在洋湖租下一间小门面卖水果，货架特意做矮了一截——坐着也够得着。店还在审核，她每天照样六点开门，说先把货备齐，别让审核通过了却没东西卖。' },
  { farmerId: 24, name: '望城蔬菜公社', region: '湖南长沙', village: '月亮岛街道', regionFull: '湖南长沙·月亮岛街道', disabilityType: '言语', businessType: '种植', certStatus: 1, incomeTotal: 132000, phone: '13899910010', idCardNo: '430104197203070024', disabilityCardNo: 'CJ43010000024', story: '公社里七户人家，四户有残疾人。老周说不清楚话，就用本子写：今天几筐、送到哪、谁家地里该浇水。他把本子翻给收购商看，一页页都是账。菜是早上摘的，人是天亮就下地的。' },
];

// v0.4 社区电商：商家/门店（社区水果店 + 农场直供点 + 自提点）
// 坐标系 GCJ-02；坐标示例围绕湖南长沙城区，便于演示 LBS
// Geohash 统一走 src/geo.js 的标准实现（与 LBS 粗筛/落库口径一致）
const { encode: geoEncode } = require('./geo');
function geoHashPrefix(lng, lat) {
  return geoEncode(lng, lat);
}
const SHOPS = [
  // 1–8 农场直供点（与原 farmer 同 ID，保留老路径）
  { shopId: 1, farmerId: 1, name: '李大哥家庭农场·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区西湖街道十八洞村直供点', lng: 112.930, lat: 28.220, businessHours: '06:00-20:00', avgPrepareMin: 30, platformRate: 0.0600, status: 1 },
  { shopId: 2, farmerId: 2, name: '王阿姨蔬菜基地·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '雨花区', address: '雨花区侯家塘潭头村直供点', lng: 112.998, lat: 28.137, businessHours: '06:00-20:00', avgPrepareMin: 25, platformRate: 0.0600, status: 1 },
  { shopId: 3, farmerId: 3, name: '赵大叔果园·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '天心区', address: '天心区坡子街梁家河村直供点', lng: 112.973, lat: 28.190, businessHours: '07:00-21:00', avgPrepareMin: 40, platformRate: 0.0600, status: 1 },
  { shopId: 4, farmerId: 4, name: '陈大哥合作社·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '开福区', address: '开福区芙蓉北路民乐村直供点', lng: 112.985, lat: 28.245, businessHours: '07:00-20:00', avgPrepareMin: 30, platformRate: 0.0600, status: 1 },
  { shopId: 5, farmerId: 5, name: '刘姐生态养殖场·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '芙蓉区', address: '芙蓉区五一大道郝堂村直供点', lng: 113.018, lat: 28.196, businessHours: '06:00-19:00', avgPrepareMin: 20, platformRate: 0.0600, status: 1 },
  { shopId: 6, farmerId: 6, name: '孙叔山货坊·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '望城区', address: '望城区高塘岭街道洒渔村直供点', lng: 112.815, lat: 28.295, businessHours: '08:00-19:00', avgPrepareMin: 30, platformRate: 0.0600, status: 1 },
  { shopId: 7, farmerId: 7, name: '周叔养蜂场·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区梅溪湖红举村直供点', lng: 112.880, lat: 28.180, businessHours: '08:00-20:00', avgPrepareMin: 30, platformRate: 0.0600, status: 1 },
  { shopId: 8, farmerId: 8, name: '张大姐竹编工坊·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '雨花区', address: '雨花区洞井街道兰沟村直供点', lng: 113.020, lat: 28.105, businessHours: '09:00-18:00', avgPrepareMin: 60, platformRate: 0.0600, status: 1 },
  // 9 社区水果店（同城自营，归属岳麓区·王代理）
  // farmerId：店主本人（19–22 与 9–12 一一对应），「商家 = 助残农户」的归属落点
  { shopId: 9, farmerId: 19, name: '鲜果园·麓山店', shopType: 1, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区麓山南路 168 号', lng: 112.948, lat: 28.171, businessHours: '07:00-22:00', avgPrepareMin: 15, platformRate: 0.0800, status: 1 },
  // 10 原为「纯自提点」，批次 4 起改为普通快递直供点（自提已下线）
  { shopId: 10, farmerId: 20, name: '农场直供点·金星中路', shopType: 4, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区金星中路 288 号 1 楼', lng: 112.950, lat: 28.175, businessHours: '08:00-21:00', avgPrepareMin: 10, platformRate: 0.0500, status: 1 },
  // 11–12 社区便利店（补齐 1~2km 档位，便于演示「1km / 1-2km / 2km外」三层）
  // 坐标按「以麓山店为原点向北偏移 1.2km / 1.8km」换算（纬度 1° ≈ 111.32km）
  { shopId: 11, farmerId: 21, name: '好邻居便利店·梅溪湖店', shopType: 2, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区梅溪湖街道枫林三路 32 号', lng: 112.9481, lat: 28.1873, businessHours: '07:00-23:00', avgPrepareMin: 12, platformRate: 0.0600, status: 1 },
  { shopId: 12, farmerId: 22, name: '果鲜生·观沙岭店', shopType: 1, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区观沙岭路 66 号', lng: 112.9481, lat: 28.1819, businessHours: '07:00-22:00', avgPrepareMin: 15, platformRate: 0.0700, status: 1 },
  // 13 待审核门店：演示「入驻审核」流程，运营在门店管理页通过 / 驳回
  // farmerId 23：待审核的店同样必须有农户主体（农户即商家，1:1）
  { shopId: 13, farmerId: 23, name: '鲜果篮·洋湖店', shopType: 1, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区洋湖街道先导路 88 号', lng: 112.9461, lat: 28.1460, businessHours: '08:00-22:00', avgPrepareMin: 18, platformRate: 0.0600, status: 0 },
  // 14 缺坐标门店：演示「批量刷新坐标」与「坐标缺失」过滤
  { shopId: 14, farmerId: 24, name: '蔬菜公社·望城直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '望城区', address: '望城区月亮岛街道办', lng: 0, lat: 0, businessHours: '07:00-19:00', avgPrepareMin: 25, platformRate: 0.0600, status: 1 },
  // 15–18 批次 G：4 位故事视频供货人的社区直供点（shopId = farmerId，与 1–8 同规则）
  { shopId: 15, farmerId: 15, name: '土家秀妈小灶·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区咸嘉湖街道枫香坡村直供点', lng: 112.938, lat: 28.205, businessHours: '08:00-19:00', avgPrepareMin: 30, platformRate: 0.0600, status: 1 },
  { shopId: 16, farmerId: 16, name: '单手强哥农家院·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '天心区', address: '天心区桂花坪楠木桥村直供点', lng: 112.982, lat: 28.108, businessHours: '08:00-19:00', avgPrepareMin: 30, platformRate: 0.0600, status: 1 },
  { shopId: 17, farmerId: 17, name: '阿远花生铺·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '芙蓉区', address: '芙蓉区东屯渡黄庄村直供点', lng: 113.032, lat: 28.190, businessHours: '08:00-19:00', avgPrepareMin: 25, platformRate: 0.0600, status: 1 },
  { shopId: 18, farmerId: 18, name: '无腿小军家庭农场·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '开福区', address: '开福区四方坪代庄村直供点', lng: 113.008, lat: 28.232, businessHours: '08:00-19:00', avgPrepareMin: 25, platformRate: 0.0600, status: 1 },
];
// 计算 geoHash 字段：缺坐标（lng=0 或 lat=0）的门店不写 hash，与 hasGeo 口径一致
SHOPS.forEach(function (s) {
  s.geoHash = (Number(s.lng) !== 0 && Number(s.lat) !== 0) ? geoHashPrefix(s.lng, s.lat) : '';
  // 批次 4：履约只剩全国快递（自提与配送范围字段已删）
  s.deliveryEnabled = s.deliveryEnabled === 0 ? 0 : 1;
  s.deliveryFeeFen = 300;
  s.freeDeliveryFen = 4900;
  s.minOrderFen = 0;
  s.freightTemplateId = Number(s.freightTemplateId) || 1;
  s.settleCycle = 'T+1';
  s.score = 5.00;
  s.soldCount = 0;
  s.createTime = '2026-10-10 09:00:00';
});

/**
 * 主体证照（《电子商务法》第二十七条核验登记）
 *
 * 两条路线，不是「填不填」的问题而是「这家店到底是谁」的问题：
 *   ① 农场直供点 / 直供服务点（shopType 3/4）：农户卖自产农副产品，
 *      依第十条免于市场主体登记 → entityType='individual'，靠 farmerId 实名核验；
 *   ② 社区水果店 / 便利店（shopType 1/2）：经营性主体 → 个体工商户，四要素齐全。
 *
 * 9 / 11 / 13 补一套完整演示证照（13 是种子里的待审核店，
 * smoke_merchant_onboard 要靠它走通「审核通过即开通工号」，缺证照会直接被门禁拦下）；
 * 12 故意留「未登记」，用来演示审核被拦、以及运营端列表里的灰色未登记标签。
 *
 * 执照照片指向 /uploads/seed/license-demo.png —— 演示环境不落这张图，
 * 运营端会显示「加载失败」占位，真实上线时由运营上传原件替换。
 * 不要改成包内 /assets/images/ 路径：那是小程序静态资源前缀，
 * 而且 shopLicense.sanitize 只接受 /uploads/ 或 http(s)，改完这家店就保存不了。
 */
SHOPS.forEach(function (s) {
  const biz = Number(s.shopType) === 1 || Number(s.shopType) === 2;
  if (!biz) {
    s.entityType = 'individual';
    s.licenseNo = '';
    s.licenseName = '';
    s.licenseImg = '';
    s.licenseExpire = '';
    // 个人豁免：核验的就是农户实名，审核通过时统一落核验时间
    s.licenseVerifiedAt = Number(s.status) === 1 ? Date.parse('2026-10-12T10:00:00') : 0;
    return;
  }
  if (s.shopId === 9 || s.shopId === 11 || s.shopId === 13) {
    s.entityType = 'individual_business';
    // 演示用假码，18 位、格式合法但不是真实主体（不要拿去报送）
    s.licenseNo = '92430104MA4L3K2X' + String(s.shopId).padStart(2, '0');
    s.licenseName = String(s.name).split('·')[0] + '（个体工商户）';
    s.licenseImg = '/uploads/seed/license-demo.png';
    s.licenseExpire = '长期';
    s.licenseVerifiedAt = Number(s.status) === 1 ? Date.parse('2026-10-12T10:00:00') : 0;
    return;
  }
  // 12：未登记（演示审核门禁）
  s.entityType = '';
  s.licenseNo = '';
  s.licenseName = '';
  s.licenseImg = '';
  s.licenseExpire = '';
  s.licenseVerifiedAt = 0;
});


/**
 * 平台资金台账（演示数据）
 *
 * 设计要求（INV-5）：Σ(direction × amount_fen) 恒等于末条 balance_fen
 * 即 balance_fen 是累计余额，每条 = 上一条 balance + direction × amount
 *
 * 覆盖全部 biz_type 演示场景：
 *   - order_in     收单入账（用户支付到平台）
 *   - platform_fee 平台技术服务费（平台留存）
 *   - dist_commission 分销佣金（出账给分销人，只记账）
 *   - agent_bonus  代理返点（出账给代理，只记账）
 *   - refund_out   退款出账（原路退回）
 *   - adjust       人工冲正（仅 SUPER_ADMIN，强审计）
 */
var PLATFORM_LEDGER = [
  // 订单 20260927151220：¥96 收单（5斤装×4 + 3斤装×1）→ 平台费 ¥4.80 → 分销佣金 ¥4.80 → 代理返点 ¥0.96
  // 注：原为 ¥100 整数，但商品价凑不出（5斤装 20.80 / 3斤装 12.80），
  // 于是台账里存在一笔「金额对不上任何订单」的孤儿分录。2026-11-24 改成能成交的真实金额，
  // 并重算后续每条 balanceFen —— 余额是逐条累加的，改中间某一笔必须全链重算，否则触发「借贷链不平」。
  { id: 1, bizType: 'order_in', orderNo: '20260927151220', shopId: 9, userId: 0, direction: 1, amountFen: 9600, balanceFen: 9600, reverseOf: 0, remark: '收单入账：高山有机番茄 5斤装×4 + 3斤装×1', createTime: '2026-09-27 15:12:20' },
  { id: 2, bizType: 'platform_fee', orderNo: '20260927151220', shopId: 9, userId: 0, direction: -1, amountFen: 480, balanceFen: 9120, reverseOf: 0, remark: '平台技术服务费 5%', createTime: '2026-09-27 15:12:21' },
  { id: 3, bizType: 'dist_commission', orderNo: '20260927151220', shopId: 9, userId: 0, direction: -1, amountFen: 480, balanceFen: 8640, reverseOf: 0, remark: '一级分销佣金 5%（冻结 7 天）', createTime: '2026-09-27 15:12:22' },
  { id: 4, bizType: 'agent_bonus', orderNo: '20260927151220', shopId: 9, userId: 0, direction: -1, amountFen: 96, balanceFen: 8544, reverseOf: 0, remark: '区域代理返点 1%（岳麓区·王代理）', createTime: '2026-09-27 15:12:23' },

  // 订单 20260928150231：¥25.60 收单（3斤装×2）→ 平台费 ¥1.28 → 分销佣金 ¥1.28
  { id: 5, bizType: 'order_in', orderNo: '20260928150231', shopId: 9, userId: 0, direction: 1, amountFen: 2560, balanceFen: 11104, reverseOf: 0, remark: '收单入账：高山有机番茄 3斤装 × 2', createTime: '2026-09-28 15:02:31' },
  { id: 6, bizType: 'platform_fee', orderNo: '20260928150231', shopId: 9, userId: 0, direction: -1, amountFen: 128, balanceFen: 10976, reverseOf: 0, remark: '平台技术服务费 5%', createTime: '2026-09-28 15:02:32' },
  { id: 7, bizType: 'dist_commission', orderNo: '20260928150231', shopId: 9, userId: 0, direction: -1, amountFen: 128, balanceFen: 10848, reverseOf: 0, remark: '一级分销佣金 5%（冻结 7 天）', createTime: '2026-09-28 15:02:33' },

  // 退款演示：订单 2 用户退款 → 原路退回 ¥25.60
  { id: 8, bizType: 'refund_out', orderNo: '20260928150231', shopId: 9, userId: 0, direction: -1, amountFen: 2560, balanceFen: 8288, reverseOf: 5, remark: '退款出账（原路退回），冲正 id=5', createTime: '2026-09-29 10:30:00' },

  // 人工冲正演示：客服核查发现 id=3 分销佣金多计提 ¥1，冲正补回
  { id: 9, bizType: 'adjust', orderNo: '20260927151220', shopId: 9, userId: 0, direction: 1, amountFen: 100, balanceFen: 8388, reverseOf: 3, remark: '人工冲正：id=3 分销佣金多计提 ¥1.00，由 superadmin 核查后冲回', createTime: '2026-09-30 14:00:00' },
];

/**
 * 分销佣金流水（演示数据）
 *
 * 与 platform_ledger 的 dist_commission / agent_bonus 分录一一对应：
 *   - 订单 20260927151220：分销佣金 ¥5 + 代理返点 ¥1（一级分销 + 区域代理）
 *   - 订单 20260928150231：分销佣金 ¥1.28（一级分销，无代理返点演示）
 *
 * 状态机（config.js commissionStatus）：
 *   0 FROZEN 冻结中 → 1 WITHDRAWABLE 已解冻（折爱心值） → 2 SETTLED 已结算
 *   退款触发 → 3 INVALID 失效
 *
 * 冻结期 7 天（distribute.freezeMs），2026-09-27 的订单佣金 2026-10-04 解冻
 */
const COMMISSION_RECORDS = [
  // 订单 20260927151220：番茄 5 斤装 ¥100，分销佣金 5%
  {
    id: 1, orderNo: '20260927151220', orderItemId: 0,
    fromUserId: 1, toUserId: 2, commissionType: 1, distLevel: 1,
    shopId: 9, baseFen: 10000, rate: 0.05, amountFen: 500,
    status: 1, freezeUntil: Date.parse('2026-10-04 15:12:22'),
    settleId: '', settleNo: '', createTime: '2026-09-27 15:12:22',
  },
  // 订单 20260927151220：代理返点 1%（commissionType=2 AGENT）
  {
    id: 2, orderNo: '20260927151220', orderItemId: 0,
    fromUserId: 1, toUserId: 0, commissionType: 2, distLevel: 0,
    shopId: 9, baseFen: 10000, rate: 0.01, amountFen: 100,
    status: 2, freezeUntil: 0,
    settleId: 'SETTLE-20261001-001', settleNo: 'BANK-2026100101', createTime: '2026-09-27 15:12:23',
  },
  // 订单 20260928150231：番茄 3 斤装 ×2 ¥25.60，分销佣金 5%
  {
    id: 3, orderNo: '20260928150231', orderItemId: 0,
    fromUserId: 1, toUserId: 2, commissionType: 1, distLevel: 1,
    shopId: 9, baseFen: 2560, rate: 0.05, amountFen: 128,
    status: 0, freezeUntil: Date.parse('2026-10-05 15:02:33'),
    settleId: '', settleNo: '', createTime: '2026-09-28 15:02:33',
  },
  // 订单 20260928150231：退款触发 → 分销佣金失效（status=3）
  {
    id: 4, orderNo: '20260928150231', orderItemId: 0,
    fromUserId: 1, toUserId: 2, commissionType: 1, distLevel: 1,
    shopId: 9, baseFen: 2560, rate: 0.05, amountFen: 128,
    status: 3, freezeUntil: 0,
    settleId: '', settleNo: '', createTime: '2026-09-29 10:30:00',
  },
];

const RAW_GOODS = [
  { id: 1, cat: 'veg', name: '高山有机番茄 3斤装', price: 1280, origin: 1580, img: 'tomato', farmerId: 1, sold: 326, stock: 356, specs: [['3斤装', 1280, 200], ['5斤装', 2080, 156]] },
  { id: 2, cat: 'veg', name: '现摘菜心 2斤装', price: 890, origin: 1090, img: 'greens', farmerId: 2, sold: 214, stock: 320, specs: [['2斤装', 890, 240], ['4斤装', 1680, 80]] },
  { id: 3, cat: 'fruit', name: '红富士苹果 5斤装', price: 1990, origin: 2490, img: 'apple', farmerId: 3, sold: 189, stock: 270, specs: [['5斤装', 1990, 180], ['10斤装', 3680, 90]] },
  { id: 4, cat: 'grain', name: '生态五常大米 5kg', price: 3990, origin: 4990, img: 'rice', farmerId: 4, sold: 152, stock: 180, specs: [['5kg', 3990, 120], ['10kg', 7580, 60]] },
  { id: 5, cat: 'egg', name: '散养土鸡蛋 30枚', price: 2580, origin: 3280, img: 'eggs', farmerId: 5, sold: 278, stock: 290, specs: [['30枚装', 2580, 200], ['60枚装', 4980, 90]] },
  { id: 6, cat: 'dry', name: '野生黑木耳 250g', price: 2250, origin: 2690, img: 'fungus', farmerId: 6, sold: 96, stock: 220, specs: [['250g', 2250, 150], ['500g', 4280, 70]] },
  { id: 7, cat: 'honey', name: '深山土蜂蜜 500g', price: 5800, origin: 6800, img: 'honey', farmerId: 7, sold: 143, stock: 150, specs: [['500g', 5800, 100], ['1000g', 10800, 50]] },
  { id: 8, cat: 'hand', name: '手工竹编收纳篮', price: 4500, origin: 5500, img: 'basket', farmerId: 8, sold: 67, stock: 65, handmade: true, specs: [['标准款', 4500, 40], ['加大款', 5800, 25]] },
  { id: 9, cat: 'veg', name: '有机小白菜 1.5斤装', price: 690, origin: 890, img: 'greens', farmerId: 2, sold: 132, stock: 260, specs: [['1.5斤装', 690, 160], ['3斤装', 1280, 100]] },
  { id: 10, cat: 'fruit', name: '山地蜜桔 5斤装', price: 1680, origin: 2180, img: 'apple', farmerId: 3, sold: 201, stock: 240, specs: [['5斤装', 1680, 150], ['10斤装', 3180, 90]] },
  { id: 11, cat: 'fruit', name: '高山脆桃 3斤装', price: 2380, origin: 2980, img: 'apple', farmerId: 3, sold: 88, stock: 120, specs: [['3斤装', 2380, 80], ['6斤装', 4480, 40]] },
  { id: 12, cat: 'grain', name: '农家自磨面粉 2.5kg', price: 1880, origin: 2380, img: 'rice', farmerId: 4, sold: 76, stock: 160, specs: [['2.5kg', 1880, 110], ['5kg', 3480, 50]] },
  { id: 13, cat: 'egg', name: '流油咸鸭蛋 20枚', price: 2980, origin: 3580, img: 'eggs', farmerId: 5, sold: 118, stock: 140, specs: [['20枚装', 2980, 100], ['40枚装', 5680, 40]] },
  { id: 14, cat: 'dry', name: '深山干香菇 200g', price: 2680, origin: 3180, img: 'fungus', farmerId: 6, sold: 64, stock: 130, specs: [['200g', 2680, 90], ['400g', 4980, 40]] },
  { id: 15, cat: 'honey', name: '蜂巢蜜 350g', price: 8800, origin: 9800, img: 'honey', farmerId: 7, sold: 41, stock: 60, specs: [['350g', 8800, 40], ['700g', 16800, 20]] },
  { id: 16, cat: 'hand', name: '手工竹编果盘', price: 6800, origin: 8000, img: 'basket', farmerId: 8, sold: 53, stock: 44, handmade: true, specs: [['标准款', 6800, 28], ['加大款', 8600, 16]] },
  // 17–20 批次 G：4 位故事视频供货人的最小在售品（故事流只收有货的农户）
  { id: 17, cat: 'grain', name: '恩施小土豆腊肉焖饭食材包', price: 3980, origin: 4680, img: 'rice', farmerId: 15, sold: 42, stock: 120, specs: [['2人份', 3980, 80], ['4人份', 6980, 40]] },
  { id: 18, cat: 'egg', name: '农家散养土鸡蛋 30枚', price: 2680, origin: 3280, img: 'eggs', farmerId: 16, sold: 66, stock: 150, specs: [['30枚装', 2680, 100], ['50枚装', 3980, 50]] },
  { id: 19, cat: 'dry', name: '带壳新鲜花生 5斤装', price: 2980, origin: 3580, img: 'fungus', farmerId: 17, sold: 38, stock: 130, specs: [['5斤装', 2980, 90], ['10斤装', 5480, 40]] },
  { id: 20, cat: 'veg', name: '沙地蜜薯 5斤装', price: 2580, origin: 3180, img: 'tomato', farmerId: 18, sold: 51, stock: 140, specs: [['5斤装', 2580, 90], ['10斤装', 4580, 50]] },
];

function buildGoods() {
  const goods = [];
  const skus = [];
  RAW_GOODS.forEach(function (g) {
    const farmer = FARMERS.filter(function (f) { return f.farmerId === g.farmerId; })[0] || FARMERS[0];
    const mainImage = IMG[g.img];
    const goodsSkus = g.specs.map(function (s, i) {
      const sku = {
        skuId: g.id * 100 + i + 1,
        goodsId: g.id,
        specName: s[0],
        price: s[1],
        stock: s[2],
        soldCount: Math.round(g.sold / g.specs.length),
      };
      skus.push(sku);
      return sku;
    });
    // v0.4：商品挂门店（一店一农产路径）
    const shop = SHOPS.find(function (s) { return s.shopId === g.farmerId; });
    goods.push({
      goodsId: g.id,
      name: g.name,
      categoryId: g.cat,
      categoryKey: g.cat,
      farmerId: g.farmerId,
      farmerName: farmer.name,
      farmerRegion: farmer.regionFull,
      farmerDisability: farmer.disabilityType,
      farmerBusiness: farmer.businessType,
      price: g.price,
      originPrice: g.origin,
      mainImage: mainImage,
      images: [mainImage, IMG[g.img === 'basket' ? 'fungus' : 'basket'], IMG.honey],
      tags: g.handmade ? ['助残手作', '乡村振兴', '产地直发'] : ['助残直供', '乡村振兴', '产地直发'],
      isCharity: 1,
      isHandmade: g.handmade ? 1 : 0,
      soldCount: g.sold,
      soldText: '月销' + g.sold,
      stock: g.stock,
      status: 1,
      sort: 100 - g.id,
      services: ['快递配送', '坏果包赔'],
      desc: '来自' + farmer.regionFull + '的' + farmer.name + '，' + farmer.businessType + '直供，订单收益直达农户。',
      skus: goodsSkus,
      // v0.4 社区电商 → 批次 4：履约只剩快递
      shopId: shop ? shop.shopId : 0,
      lng: shop ? shop.lng : 0,
      lat: shop ? shop.lat : 0,
      geoHash: shop ? shop.geoHash : '',
      fulfillTypes: ['delivery'],
    });
  });

  // v0.4：纯商家自营商品（无挂农户，社区水果店/便利店在售）
  // 批次 4 起统一全国快递发货（自提已下线）
  // 社区门店商品
  //
  // 9–12 号店自 2026-11-03 起有了店主农户档案（店 ↔ 农户 1:1），商品归属跟着农户走：
  // farmerId 落到店主，isCharity=1，助残标签随之生效。
  // 没挂农户的门店（13/14 号等）仍按门店自营处理：farmerId 置 0，
  // 运营端「归属」列与 C 端据此区分「农户直供」与「门店自营」两条路径。
  COMMUNITY_GOODS.forEach(function (g) {
    const shop = SHOPS.filter(function (s) { return s.shopId === g.shopId; })[0];
    if (!shop) return;
    const farmer = FARMERS.filter(function (f) {
      return Number(f.farmerId) === Number(g.farmerId || shop.farmerId || 0);
    })[0];
    const goodsId = g.id;
    const mainImage = IMG[g.img];
    const goodsSkus = g.specs.map(function (s, i) {
      const sku = {
        skuId: goodsId * 100 + i + 1,
        goodsId: goodsId,
        specName: s[0],
        price: s[1],
        stock: s[2],
        soldCount: Math.round(g.sold / g.specs.length),
      };
      skus.push(sku);
      return sku;
    });
    goods.push({
      goodsId: goodsId,
      name: g.name,
      categoryId: g.cat,
      categoryKey: g.cat,
      farmerId: farmer ? farmer.farmerId : 0,
      farmerName: farmer ? farmer.name : shop.name,
      farmerRegion: farmer ? farmer.regionFull : shop.city + '·' + shop.district,
      farmerDisability: farmer ? farmer.disabilityType : '',
      farmerBusiness: farmer ? farmer.businessType : '社区商家自营',
      price: g.price,
      originPrice: g.origin,
      mainImage: mainImage,
      images: [mainImage, IMG.apple, IMG.greens],
      tags: farmer ? ['助残直供', '快递配送', '坏果包赔'] : ['产地直供', '快递配送', '坏果包赔'],
      isCharity: farmer ? 1 : 0,
      isHandmade: 0,
      soldCount: g.sold,
      soldText: '月销' + g.sold,
      stock: g.stock,
      status: 1,
      sort: 100 - goodsId,
      services: ['产地现发', '坏果包赔', '快递配送'],
      desc: farmer
        ? '来自' + farmer.regionFull + '的' + farmer.name + '，' + farmer.businessType + '直供，订单收益直达农户。'
        : shop.name + ' 在售，产地直发全国，快递费以结算页为准。',
      skus: goodsSkus,
      shopId: shop.shopId,
      lng: shop.lng,
      lat: shop.lat,
      geoHash: shop.geoHash,
      fulfillTypes: ['delivery'],
    });
  });

  return { goods: goods, skus: skus };
}

/**
 * 商品评价种子（只用于演示环境「评价数 / 好评率」有可读内容）。
 *
 * 生产数据由真实订单评价沉淀，这里的文案刻意保持通用，不虚构疗效、不承诺功效。
 * 昵称以脱敏形式落库（nicknameMasked=true），与公示口径一致，避免前端二次脱敏出错。
 */
function buildReviews(goods) {
  const util = require('./util');
  const names = ['李**', '王**', '张**', '陈**', '刘**', '周**', '吴**', '赵**', '孙**', '何**'];
  const phrases = [
    '收到就拆了，很新鲜，包装也扎实，家里老人很喜欢。',
    '第二次回购了，产地直发的东西吃着放心。',
    '物流比预期快，个头匀称，会再买。',
    '按说明放了几天，口感更好，值得支持。',
    '分量足，坏果很少，客服回复也及时。',
    '给爸妈买的，他们说和老家味道一样。',
  ];
  const reviews = [];
  let id = 1;
  const now = Date.now();
  (goods || []).forEach(function (g) {
    // 3–5 条：按 goodsId 稳定变化，同一份种子每次启动一致
    const count = 3 + (Number(g.goodsId || 0) % 3);
    for (let i = 0; i < count; i++) {
      // 每 7 个商品安排一条 3 星，避免所有商品都是 100% 好评率（看起来像假数据）
      const rating = (Number(g.goodsId) % 7 === 0 && i === count - 1) ? 3 : (i === 1 ? 4 : 5);
      const replied = i === 0 && Number(g.goodsId) % 4 === 0;
      reviews.push({
        id: id++,
        // 种子评价给一个唯一订单号：真实评价按 orderNo + goodsId + skuId 去重，
        // 种子数据也不能出现「同一订单同一商品多条」的脏口径。
        orderNo: 'SEED-' + Number(g.goodsId) + '-' + (i + 1),
        goodsId: Number(g.goodsId),
        skuId: (g.skus && g.skus[0] && g.skus[0].skuId) || 0,
        shopId: Number(g.shopId || 0),
        farmerId: Number(g.farmerId || 0),
        goodsName: String(g.name || ''),
        goodsImage: String(g.mainImage || ''),
        userId: 0,
        nickname: names[(Number(g.goodsId) + i) % names.length],
        nicknameMasked: true,
        rating: rating,
        content: phrases[(Number(g.goodsId) * 2 + i) % phrases.length],
        specText: (g.skus && g.skus[0] && g.skus[0].specName) || '',
        status: 1,
        sort: id,
        createTime: util.formatTime(now - (i + 1) * 86400000 - Number(g.goodsId) * 3600000, 'YYYY-MM-DD HH:mm:ss'),
        // 部分种子评价带一条商家回复，演示商家端「已回复」状态与买家端展示
        replyContent: replied ? '谢谢你的支持，我们会继续把好每一道关。' : '',
        replyTime: replied
          ? util.formatTime(now - i * 86400000 - Number(g.goodsId) * 3600000, 'YYYY-MM-DD HH:mm:ss')
          : '',
        replyByName: replied ? String(g.farmerName || '') : '',
      });
    }
  });
  return reviews;
}

/**
 * v0.4 社区门店自营商品（挂 9/10/11/12 号城市门店）
 *
 * 批次 4 起 10 号也是普通快递直供点（原「纯自提点」已随自提下线改造）。
 * fulfillTypes 统一 ['delivery']，这里不用按门店能力推导。
 */
/**
 * v0.4 社区门店自营商品（挂 9/10/11/12 号城市门店）
 *
 * 批次 4 起 10 号也是普通快递直供点（原「纯自提点」已随自提下线改造）。
 * fulfillTypes 统一 ['delivery']，这里不用按门店能力推导。
 *
 * farmerId：店主农户（19–22，与 9–12 号店一一对应）。留空则由门店的 farmerId 兜底，
 * 这两处必须同源，否则「商品归农户、店铺不归农户」会出现爱心页拿不到人的半拉子状态。
 */
const COMMUNITY_GOODS = [
  { id: 101, shopId: 9, farmerId: 19, cat: 'fruit', name: '当季赣南脐橙（现摘现发）', price: 1980, origin: 2980, img: 'apple', sold: 268, stock: 160, specs: [['3斤装', 1980, 60], ['5斤装', 2980, 70], ['9斤装', 4980, 30]] },
  { id: 102, shopId: 9, farmerId: 19, cat: 'fruit', name: '海南贵妃芒 5 斤', price: 2580, origin: 3580, img: 'apple', sold: 194, stock: 90, specs: [['5斤装', 2580, 60], ['10斤装', 4580, 30]] },
  { id: 103, shopId: 9, farmerId: 19, cat: 'fruit', name: '本地水蜜桃（当日现摘）', price: 3280, origin: 4280, img: 'apple', sold: 87, stock: 40, specs: [['4个装', 3280, 25], ['6个装', 4580, 15]] },
  { id: 104, shopId: 9, farmerId: 19, cat: 'veg', name: '现摘小青菜 500g', price: 680, origin: 980, img: 'tomato', sold: 512, stock: 200, specs: [['500g', 680, 120], ['1kg', 1280, 80]] },
  // 10 号（原纯自提点）：批次 4 起支持快递
  { id: 109, shopId: 10, farmerId: 20, cat: 'veg', name: '小区现磨豆浆（每日现磨）', price: 800, origin: 1200, img: 'eggs', sold: 430, stock: 60, specs: [['500ml', 800, 40], ['1L', 1500, 20]] },
  { id: 110, shopId: 10, farmerId: 20, cat: 'veg', name: '放心豆芽 400g', price: 480, origin: 680, img: 'tomato', sold: 268, stock: 80, specs: [['400g', 480, 60], ['800g', 880, 20]] },
  { id: 105, shopId: 11, farmerId: 21, cat: 'veg', name: '土鸡蛋 10 枚装', price: 1980, origin: 2580, img: 'eggs', sold: 336, stock: 150, specs: [['10枚', 1980, 100], ['20枚', 3580, 50]] },
  { id: 106, shopId: 11, farmerId: 21, cat: 'veg', name: '农家西红柿 2 斤', price: 1180, origin: 1580, img: 'tomato', sold: 221, stock: 110, specs: [['2斤', 1180, 80], ['5斤', 2580, 30]] },
  { id: 107, shopId: 12, farmerId: 22, cat: 'fruit', name: '进口车厘子 500g', price: 3980, origin: 4980, img: 'apple', sold: 156, stock: 60, specs: [['500g', 3980, 40], ['1kg', 6980, 20]] },
  { id: 108, shopId: 12, farmerId: 22, cat: 'fruit', name: '麒麟西瓜（整果 8 斤+）', price: 1580, origin: 2280, img: 'apple', sold: 289, stock: 120, specs: [['单个', 1580, 90], ['两个', 2980, 30]] },
];

const BANNERS = [
  {
    id: 1, image: IMG.banner1, linkType: 'category', linkValue: 'veg', sort: 1, title: '助残增收 · 农货直供',
    position: 'home_main', status: 1, impressions: 324000, clickCount: 22032, startTime: '', endTime: '',
    createTime: '2026-08-31 09:00:00',
  },
  {
    id: 2, image: IMG.banner2, linkType: 'content', linkValue: 'charity', sort: 2, title: '助残手作 · 爱心直达',
    position: 'charity', status: 1, impressions: 182000, clickCount: 16562, startTime: '', endTime: '',
    createTime: '2026-09-10 09:00:00',
  },
];

const CHARITY_ZONE = {
  title: '助残增收专区',
  subTitle: '收益直达农户',
  desc: '残疾人农户直供农货与手作，订单收益直达农户。',
  images: [
    { image: IMG.charity1, label: '助残手作 · 爱心直达' },
    { image: IMG.charity2, label: '竹编工坊 · 非遗传承' },
  ],
  link: '/pages/farmer-list/index',
};

/**
 * 收货地址
 *
 * lng/lat 不能省：v0.4 起「拿不到可信坐标就不给配送」——缺坐标会退到长沙市中心
 * 兜底点算出假距离，把几公里外的用户判成在配送范围内。真实链路里地址由地图
 * 选点产生、必然带经纬度，演示数据必须对齐，否则一跑配送就被正确地拒掉。
 *
 * 坐标取值经过校验：对 9/11/12 号配送门店分别约 0.9 / 1.0 / 0.5km，稳稳落在
 * 2km 范围内并留足余量；开福区那个刻意放到 8km 外，用于演示超范围置灰。
 */
const ADDRESSES = [
  { addressId: 1, userId: 1, name: '杨小满', phone: '13800001234', region: '湖南省 长沙市 岳麓区', detail: '麓谷大道 88 号 创客大厦 12F', lng: 112.9455, lat: 28.1785, isDefault: 1 },
  { addressId: 2, userId: 1, name: '杨小满', phone: '13800001234', region: '湖南省 长沙市 开福区', detail: '湘江北路 66 号 2 栋 1803', lng: 112.9905, lat: 28.2386, isDefault: 0 },
];

const MESSAGES = [
  { msgId: 1, userId: 1, type: 'order', title: '商家已发货', content: '订单 20260928002 已由中通快递发出，运单号 ZT20260928002，请注意查收。', time: '2026-09-28 18:20', read: false },
  { msgId: 2, userId: 1, type: 'fund', scope: 'merchant', title: '农户收益已结算', content: '本期助农增收 ¥1,286.30 已按 T+1 人工结算完成。', time: '2026-09-28 09:00', read: false },
  { msgId: 3, userId: 1, type: 'cert', scope: 'merchant', title: '农户认证通过', content: '「李大哥家庭农场」的助残农户认证已通过审核，感谢您的支持。', time: '2026-09-26 15:42', read: true },
  { msgId: 4, userId: 1, type: 'order', title: '待付款提醒', content: '订单 20260929001 将在 15 分钟内自动取消，请尽快完成支付。', time: '2026-09-29 10:13', read: true },
];

const HOT_KEYWORDS = ['土鸡蛋', '五常大米', '竹编', '土蜂蜜', '有机番茄', '黑木耳', '苹果'];

/** 收益明细（农户侧只读账单；农户到手 = 订单实付 × 0.68） */
const FARMER_INCOME_SEED = [
  { orderNo: '20260928150231', date: '2026-09-28', goodsName: '高山有机番茄 3斤装', spec: '3斤装', qty: 2, amountFen: 2560, settleStatus: 0, settleDate: '' },
  { orderNo: '20260928104412', date: '2026-09-28', goodsName: '现摘菜心 2斤装', spec: '2斤装', qty: 3, amountFen: 2670, settleStatus: 0, settleDate: '' },
  { orderNo: '20260927193005', date: '2026-09-27', goodsName: '有机小白菜 1.5斤装', spec: '1.5斤装', qty: 4, amountFen: 2760, settleStatus: 0, settleDate: '' },
  { orderNo: '20260927151220', date: '2026-09-27', goodsName: '高山有机番茄 3斤装', spec: '5斤装', qty: 1, amountFen: 2080, settleStatus: 0, settleDate: '' },
  { orderNo: '20260926180833', date: '2026-09-26', goodsName: '现摘菜心 2斤装', spec: '4斤装', qty: 2, amountFen: 3360, settleStatus: 1, settleDate: '2026-09-27' },
  { orderNo: '20260926112207', date: '2026-09-26', goodsName: '高山有机番茄 3斤装', spec: '3斤装', qty: 5, amountFen: 6400, settleStatus: 1, settleDate: '2026-09-27' },
  { orderNo: '20260925164059', date: '2026-09-25', goodsName: '有机小白菜 1.5斤装', spec: '3斤装', qty: 2, amountFen: 2560, settleStatus: 1, settleDate: '2026-09-26' },
  { orderNo: '20260925093318', date: '2026-09-25', goodsName: '现摘菜心 2斤装', spec: '2斤装', qty: 6, amountFen: 5340, settleStatus: 1, settleDate: '2026-09-26' },
  { orderNo: '20260924175902', date: '2026-09-24', goodsName: '高山有机番茄 3斤装', spec: '5斤装', qty: 3, amountFen: 6240, settleStatus: 1, settleDate: '2026-09-25' },
  { orderNo: '20260924120541', date: '2026-09-24', goodsName: '有机小白菜 1.5斤装', spec: '1.5斤装', qty: 2, amountFen: 1380, settleStatus: 1, settleDate: '2026-09-25' },
  { orderNo: '20260923182116', date: '2026-09-23', goodsName: '现摘菜心 2斤装', spec: '4斤装', qty: 1, amountFen: 1680, settleStatus: 1, settleDate: '2026-09-24' },
  { orderNo: '20260923140903', date: '2026-09-23', goodsName: '高山有机番茄 3斤装', spec: '3斤装', qty: 4, amountFen: 5120, settleStatus: 1, settleDate: '2026-09-24' },
  { orderNo: '20260922152744', date: '2026-09-22', goodsName: '有机小白菜 1.5斤装', spec: '3斤装', qty: 3, amountFen: 3840, settleStatus: 1, settleDate: '2026-09-23' },
  { orderNo: '20260922103827', date: '2026-09-22', goodsName: '现摘菜心 2斤装', spec: '2斤装', qty: 2, amountFen: 1780, settleStatus: 1, settleDate: '2026-09-23' },
  { orderNo: '20260921154403', date: '2026-09-21', goodsName: '高山有机番茄 3斤装', spec: '5斤装', qty: 12, amountFen: 24960, settleStatus: 1, settleDate: '2026-09-22' },
  { orderNo: '20260921093310', date: '2026-09-21', goodsName: '现摘菜心 2斤装', spec: '4斤装', qty: 10, amountFen: 16800, settleStatus: 1, settleDate: '2026-09-22' },
  { orderNo: '20260920162945', date: '2026-09-20', goodsName: '高山有机番茄 3斤装', spec: '3斤装', qty: 15, amountFen: 19200, settleStatus: 1, settleDate: '2026-09-21' },
  { orderNo: '20260919174002', date: '2026-09-19', goodsName: '有机小白菜 1.5斤装', spec: '1.5斤装', qty: 20, amountFen: 13800, settleStatus: 1, settleDate: '2026-09-20' },
  { orderNo: '20260919100833', date: '2026-09-19', goodsName: '现摘菜心 2斤装', spec: '2斤装', qty: 16, amountFen: 14240, settleStatus: 1, settleDate: '2026-09-20' },
  { orderNo: '20260918153921', date: '2026-09-18', goodsName: '高山有机番茄 3斤装', spec: '5斤装', qty: 8, amountFen: 16640, settleStatus: 1, settleDate: '2026-09-19' },
  { orderNo: '20260830112840', date: '2026-08-30', goodsName: '现摘菜心 2斤装', spec: '2斤装', qty: 9, amountFen: 8010, settleStatus: 1, settleDate: '2026-08-31' },
  { orderNo: '20260828094512', date: '2026-08-28', goodsName: '高山有机番茄 3斤装', spec: '3斤装', qty: 11, amountFen: 14080, settleStatus: 1, settleDate: '2026-08-29' },
];

/**
 * 角色（与运营端 PERMISSION_TREE 权限码一致）
 * 权限由角色推导，账号只挂 roleCodes —— 与 admin/src/mock 的模型相同。
 */
const ROLES = [
  {
    id: 1, roleCode: 'SUPER_ADMIN', roleName: '超级管理员', builtin: true, status: 1,
    remark: '内置角色，拥有全部权限；账号数 ≤ 2', permissions: ['*'],
  },
  {
    id: 2, roleCode: 'OPERATOR', roleName: '运营专员', builtin: false, status: 1,
    remark: '日常运营：商品上下架、履约接单核销、专区内容',
    permissions: [
      'dashboard:view', 'goods:goods:view', 'goods:goods:status', 'goods:goods:save',
      'goods:goods:onbehalf', 'order:order:view',
      /*
       * 2026-12-14 修复：这里原本还有 'order:fulfill:verify'（自提核销），
       * 该权限码已随自提功能下线从两棵权限树里删除，但种子一直留着。
       * 后果不是 403 而是更隐蔽的：运营打开「角色管理 → 编辑运营专员 → 保存」时，
       * 服务端按 PERMISSION_TREE 校验会报 40011「权限码不在权限树内」——
       * 这个内置角色变成**改不了也存不下**。已删除。
       */
      'order:order:urge', 'order:fulfill:accept', 'fund:commission:view',
      // 客服回电要用完整手机号：单独一个权限点，每次查看都落操作日志
      'order:contact:view',
      // 用户聚合（只读）：客服按昵称/ID 找到人，一次看全各台账（不含发放/打款）
      'user:user:view',
      // 资金只读：结算单 / 支付台账 / 分账配置与快照。运营能看不能改（人工冲正、改配置仍归超管）。
      'settlement:settlement:view', 'finance:ledger:view', 'fund:settlement:view',
      'fund:love:view',
      'farmer:farmer:view', 'farmer:farmer:save', 'charity:banner:view', 'charity:content:view',
      'charity:content:save', 'stats:stats:view', 'message:message:view',
      'shop:shop:view', 'shop:shop:save', 'shop:shop:status',
      'content:exposure:view', 'content:exposure:edit', 'lead:view', 'lead:follow',
      'content:shoot:view', 'content:shoot:edit',
      /*
       * 公益项目审核（P1 T3.1 授权表）：audit 给超管+运营。
       * 运营新建/编辑项目后如果只能等超管补审，C 端会长时间看不到新项目；
       * 授予 audit 后保存即通过（T3.4 语义），超管随时可在审核列纠错改判。
       */
      'charity:project:audit',
      /*
       * 短视频/证书/故事/捐赠/时长：原先整组缺失，导致运营专员实测 40302、只有超管能用。
       * 取两边并集（C 的 fund:duration:grant 是「发放公益时长」，D 缺；D 的 content:video:*
       * 是短视频管理页要用的权限码，C 缺 —— 少任何一个对应的页面按钮点了都会 40302）。
       */
      'content:video:view', 'content:video:edit',
      'content:cert:view', 'content:cert:edit', 'farmer:story:edit',
      'fund:donation:view', 'fund:duration:view', 'fund:duration:edit', 'fund:duration:grant',
      // 内容审核（A40）：平台专属，2026-12-04 从 goods:goods:view 拆出
      'content:audit:view', 'content:audit:edit',
    ],
  },
  {
    id: 3, roleCode: 'AUDITOR', roleName: '农户审核员', builtin: false, status: 1,
    remark: '仅农户认证审核相关权限，任务完成即收回材料查看权',
    permissions: [
      'dashboard:view', 'farmer:farmer:view', 'farmer:farmer:audit', 'farmer:material:view',
      'shop:shop:view', 'shop:shop:audit',
      /*
       * 风控只读（P1 T3.1 授权表）：view 可给审计角色 —— 审计员复核自捐拦截事件
       * 需要先看到事件与退款回滚流水；dispose（定性/追偿）仍仅超管，
       * 该角色无法把「误报」改成「违规」或对用户资产做处置。
       */
      'fund:risk:view',
    ],
  },
  /**
   * 商家 / 助残农户（AU）
   *
   * 与运营端的关键区别：**没有任何 farmer:/fund:/content: 权限**。
   * 商家看全平台台账的能力不是「界面藏起来」，而是权限码本身就不发 ——
   * 界面藏按钮挡不住直接调接口，权限码缺失才是硬边界。
   * 数据域隔离另外由 merchantScope 负责（权限管「能不能用这个功能」，数据域管「能看到谁的数据」）。
   */
  {
    id: 4, roleCode: 'AU', roleName: '商家', builtin: false, status: 1,
    remark: '店铺商家 / 助残农户：只看自己这家店，负责上货、发货、售后、看经营与结算',
    permissions: [
      'merchant:merchant:view', 'merchant:shop:save',
      'goods:goods:view', 'goods:goods:save', 'goods:goods:status',
      'order:order:view', 'order:order:urge', 'order:order:aftersale', 'order:fulfill:accept',
      // 发货时按需查看本店订单完整收件信息；列表仍脱敏，该接口逐次写操作日志
      'order:contact:view',
    ],
  },
];

/** 后台账号（密码仅演示用，生产需加盐哈希 + 强口令策略） */
const password = require('./password');

const ADMIN_USERS = [
  {
    adminId: 1, account: 'superadmin', password: password.hashCached('123456'), name: '超级管理员',
    // MFA 已下线（2026-11-17）：运营端只保留强密码 + 失败锁定 + 操作审计
    orgName: '乡村振兴项目组', status: 1, mfaEnabled: false, lastLoginTime: '2026-09-30 09:00:00',
    roleCodes: ['SUPER_ADMIN'],
    failCount: 0, lockedUntil: 0, passwordUpdatedAt: '2026-09-30 09:00:00',
  },
  {
    adminId: 2, account: 'operator', password: password.hashCached('123456'), name: '运营管理员',
    orgName: '乡村振兴项目组', status: 1, mfaEnabled: false, lastLoginTime: '2026-09-30 08:30:00',
    roleCodes: ['OPERATOR'], mfaSecret: '', failCount: 0, lockedUntil: 0, passwordUpdatedAt: '2026-09-30 08:30:00',
  },
  {
    adminId: 3, account: 'auditor', password: password.hashCached('123456'), name: '农户审核员',
    orgName: '乡村振兴项目组', status: 1, mfaEnabled: false, lastLoginTime: '2026-09-29 16:20:00',
    roleCodes: ['AUDITOR'], mfaSecret: '', failCount: 0, lockedUntil: 0, passwordUpdatedAt: '2026-09-29 16:20:00',
  },
  /**
   * 商家账号（AU）
   *
   * 关键：光有 AU 角色不够，还必须挂 shop_id —— merchantScope 靠它收窄数据域。
   * shop_id=0 会被判为 kind='unbound' 并报 40304「账号未绑定门店」，商家端等于没接通。
   * 这里建两家店，既覆盖正常使用，也用来验证「A 店看不到 B 店数据」。
   */
  {
    adminId: 4, account: 'merchant1', password: password.hashCached('123456'), name: '一号门店商家',
    orgName: '李大哥家庭农场直供点', status: 1, mfaEnabled: false, lastLoginTime: '2026-11-03 09:00:00',
    roleCodes: ['AU'], shopId: 1, farmerId: 0,
    mfaSecret: '', failCount: 0, lockedUntil: 0, passwordUpdatedAt: '2026-11-03 09:00:00',
  },
  {
    adminId: 5, account: 'merchant2', password: password.hashCached('123456'), name: '二号门店商家',
    orgName: '王阿姨蔬菜基地直供点', status: 1, mfaEnabled: false, lastLoginTime: '2026-11-03 09:00:00',
    roleCodes: ['AU'], shopId: 2, farmerId: 0,
    mfaSecret: '', failCount: 0, lockedUntil: 0, passwordUpdatedAt: '2026-11-03 09:00:00',
  },
];

const USER = {
  userId: 1,
  openid: '',
  /*
   * P1-4（2026-11-25）：唯一一个允许被认领的账号。
   * 认领 = 首个微信登录者继承这个用户（保住演示数据与 e2e 断言都挂在 userId 1 上）。
   * 生产环境不允许开认领（启动自检 fatal），这里只是为了让本地联调不必手动造用户。
   */
  claimable: true,
  nickname: '爱心用户 1234',
  avatar: '',
  roleTag: '助残同行者',
  couponCount: 2,
  isLogin: false,
  loveOrderCountBase: 5,
  lovePointBase: 123,
  // v0.4 社区电商
  inviteCode: 'XZ1A2B',         // 用户专属邀请码
  inviterUserId: 0,             // 上级邀请人（0=无）
};

/** 当前登录用户绑定的农户档案（未入驻，可完整走「提交认证 → 待审核 → 已认证」） */
const FARMER_SELF = {
  farmerId: 1,
  userId: 1,
  name: '',
  contactName: '',
  phone: '',
  region: [],
  regionText: '',
  disabilityType: '',
  disabilityLevel: 0,
  manageType: '',
  certStatus: -1,
  submitTime: 0,
  certTime: 0,
  rejectReason: '',
  materialDeleted: false,
  materials: [],
};

function buildOrders() {
  const now = Date.now();
  const goods = buildGoods().goods;
  const mk = function (orderNo, status, itemsSpec, offsetMinutes) {
    const items = itemsSpec.map(function (s) {
      const g = goods.filter(function (x) { return x.goodsId === s[0]; })[0];
      const sku = g.skus.filter(function (x) { return x.specName === s[1]; })[0] || g.skus[0];
      return {
        goodsId: g.goodsId,
        skuId: sku.skuId,
        goodsName: g.name,
        spec: sku.specName,
        image: g.mainImage,
        price: sku.price,
        qty: s[2],
        farmerId: g.farmerId,
        farmerName: g.farmerName,
        farmerIncome: Math.round(sku.price * s[2] * 0.68),
      };
    });
    const totalAmount = items.reduce(function (sum, i) { return sum + i.price * i.qty; }, 0);
    const createTime = now - offsetMinutes * 60 * 1000;
    return {
      orderNo: orderNo,
      userId: 1,
      status: status,
      createTime: createTime,
      payTime: status >= 1 ? createTime + 60 * 1000 : null,
      shipTime: status >= 2 ? createTime + 40 * 60 * 1000 : null,
      receiveTime: status >= 3 ? createTime + 3 * 24 * 60 * 60 * 1000 : null,
      finishTime: status === 3 ? createTime + 3 * 24 * 60 * 60 * 1000 : null,
      cancelTime: status === 4 ? createTime + 15 * 60 * 1000 : null,
      totalAmount: totalAmount,
      freightAmount: 0,
      payAmount: totalAmount,
      remark: '',
      receiverName: '杨小满',
      receiverPhone: '13800001234',
      receiverAddress: '湖南省长沙市岳麓区 麓谷大道 88 号 创客大厦 12F',
      express: null,
      refund: null,
      items: items,
    };
  };
  // 批次 4 社区履约订单构造器：履约只剩全国快递（fulfillType=2）
  const mkCommunity = function (orderNo, status, itemsSpec, offsetMinutes, opts) {
    const o = mk(orderNo, status, itemsSpec, offsetMinutes);
    o.fulfillType = 2;
    o.shopId = opts.shopId;                  // 发货店铺
    o.deliveryFee = opts.deliveryFee || 0;   // 快递费（分，满额包邮为 0）
    o.freightAmount = o.deliveryFee;         // 社区订单运费 = 快递费
    o.payAmount = o.totalAmount + o.deliveryFee;
    if (status >= 2 && !opts.noExpress) {
      o.deliverTime = o.createTime + 90 * 60 * 1000;
      // 快递轨迹（与 admin/fulfill.js accept 同口径：真实快递公司 + 运单号）
      const fmt = function (ts) {
        const dte = new Date(ts);
        const p = function (n) { return (n < 10 ? '0' : '') + n; };
        return dte.getFullYear() + '-' + p(dte.getMonth() + 1) + '-' + p(dte.getDate()) + ' ' + p(dte.getHours()) + ':' + p(dte.getMinutes());
      };
      o.express = {
        company: opts.company || '中通快递',
        no: opts.expressNo || 'ZT' + String(orderNo).slice(-8),
        traces: [
          { time: fmt(o.deliverTime + 40 * 60 * 1000), text: '【运输中】包裹已到达长沙转运中心' },
          { time: fmt(o.deliverTime), text: '【已发货】包裹已交 ' + (opts.company || '中通快递') + ' 揽收' },
        ],
      };
    }
    return o;
  };
  const list = [
    // 全部为社区履约订单（挂麓山店 shopId=9），统一全国快递
    // 1 待付款的快递订单
    mkCommunity('20260929001', 0, [[2, '2斤装', 2]], 12, { shopId: 9 }),
    // 2 待接单的快递订单（支付后等商家接单发货）
    mkCommunity('20260928002', 1, [[1, '3斤装', 1], [8, '标准款', 1]], 26 * 60, { shopId: 9 }),
    // 3 运输中的快递订单：已发货，物流轨迹
    mkCommunity('20260927003', 2, [[5, '30枚装', 2]], 2 * 24 * 60, { shopId: 9, deliveryFee: 300 }),
    // 4 已完成的快递订单：用户已确认收货
    mkCommunity('20260925004', 3, [[7, '500g', 1]], 5 * 24 * 60, { shopId: 9, deliveryFee: 300 }),
    // 5 待接单的快递订单
    mkCommunity('20261013005', 1, [[1, '3斤装', 1]], 30, { shopId: 9 }),
    // 6 运输中的快递订单
    mkCommunity('20261012006', 2, [[101, '当季赣南脐橙', 2]], 22 * 60, { shopId: 9, deliveryFee: 300 }),
    // 7 已完成的快递订单
    mkCommunity('20261010007', 3, [[104, '现摘小青菜 500g', 3]], 3 * 24 * 60, { shopId: 9, deliveryFee: 300 }),

    /*
     * 下面两笔是给 PLATFORM_LEDGER 里手写的资金演示分录「认主」的。
     * 台账 #1–#9 一直在演示完整资金链路（收单 → 平台费 → 分销 → 代理 → 退款 → 人工冲正），
     * 但订单集合里从来没有这两个订单号 —— 资金对账报 5 条「台账分录找不到订单」
     * 和 1 条「退款出账找不到退款单」。金额按台账实际数字反推商品组合：
     *   20260927151220 = 5斤装×4 + 3斤装×1 = 2080×4 + 1280 = ¥96.00（对应台账 order_in 9600）
     *   20260928150231 = 3斤装×2 = 1280×2 = ¥25.60（对应台账 order_in 2560）
     */
    mkCommunity('20260927151220', 3, [[1, '5斤装', 4], [1, '3斤装', 1]], 58 * 24 * 60, { shopId: 9 }),
    // 已取消（取消后原路退款），所以不给运单号
    mkCommunity('20260928150231', 4, [[1, '3斤装', 2]], 57 * 24 * 60, { shopId: 9, noExpress: true }),
  ];
  /*
   * 这笔订单是「取消后原路退款」的演示样本，要和两处数据三方对齐：
   *   - refundTransactions 里的 TK20260928150231（amountFen 2560, status 'refunded'）
   *   - PLATFORM_LEDGER 里的 #8 refund_out（¥25.60）
   * 订单自身必须带 refund 对象，否则 payment.reconcileLocal 会报两条严重告警：
   *   · refund_amount_mismatch —— 退款流水金额与订单退款金额不一致（order.refund.amount 缺失）
   *   · refund_done_order_open —— 渠道退款已完成，但订单未进入已退款/已取消
   * 豁免条件是「已取消 + refund.auto=true」，所以这两项必须给全；
   * refund.status 必须是 3（已退款）而不是 1（审核通过），否则又会报
   * 「订单已取消，退款仍停留在审核通过」。
   */
  list.forEach(function (o) {
    if (String(o.orderNo) !== '20260928150231') return;
    o.refund = { amount: 2560, status: 3, auto: true, reason: '用户取消订单' };
  });
  return list;
}

/**
 * 演示用分账快照：给「已支付」状态的历史订单补一条口径完整的快照（status=1 已配置）。
 *
 * 为什么必须有
 * ------------
 * 资金三层对账（`fundAudit` 第二层）的硬要求：每笔已支付订单都要有一笔口径完整的快照。
 * 少了它就报两条告警——「已支付订单缺少分账快照」（高风险）和「缺少收单入账」（严重），
 * 运营端一打开资金页就是一片红。上线验收时这会直接被当成「资金功能坏了」。
 *
 * 为什么不能直接调 settlementSnapshot.record()
 * ------------------------------------------
 * 它读 `settlementConfigs`，而种子里是空的（刻意为空：多个用例断言「初始无配置」）。
 * 配置为空时 record() 算出的快照是 status=0「未配置挂起」，照样报
 * 「已支付订单分账配置缺失」，等于没修。给种子配全局分账配置又会让那批断言全红
 * （历史上踩过：前一个脚本留下的结算配置让后一个脚本的「初始无配置」必红）。
 *
 * 所以这里按演示口径**直接定格**。快照本身是自包含的——对账只校验它自己平不平，
 * 不会回头查全局配置是否真的配过。
 *
 * 比例口径
 * --------
 * 与 PLATFORM_LEDGER 里手写的分录保持一致：平台 5% + 分销 5% + 代理 1% = 11%，
 * 供货方拿 89%。每行先算平台与推广（四舍五入），**余数全部归供货方**，
 * 于是 `supplierFen + platformFen + promoterFen` 恒等于该行货款，
 * 整单的 `split_sum_mismatch` / `snapshot_amount_mismatch` / 金额恒等式同时成立。
 */
const DEMO_SPLIT_BP = { platform: 500, promoter: 600 };   // 万分比：5% / 6%
const DEMO_PAID_STATUS = [1, 2, 3, 5, 6];                 // 与 fundAudit.PAID_ORDER_STATUS 同口径

function demoSettlementSnapshots(orders) {
  const out = [];
  (orders || []).forEach(function (o) {
    if (DEMO_PAID_STATUS.indexOf(Number(o.status)) === -1) return;
    const goodsFen = Math.max(0, Number(o.payAmount || 0) - Number(o.freightAmount || 0));
    if (!goodsFen) return;

    const lines = [];
    let sumSupplier = 0;
    let sumPlatform = 0;
    let sumPromoter = 0;
    (o.items || []).forEach(function (it) {
      const listFen = Math.round(Number(it.price || 0) * Number(it.qty || 0));
      if (listFen <= 0) return;
      const platformFen = Math.round(listFen * DEMO_SPLIT_BP.platform / 10000);
      const promoterFen = Math.round(listFen * DEMO_SPLIT_BP.promoter / 10000);
      const supplierFen = listFen - platformFen - promoterFen;
      sumSupplier += supplierFen;
      sumPlatform += platformFen;
      sumPromoter += promoterFen;
      lines.push({
        goodsId: it.goodsId, skuId: it.skuId, goodsName: it.goodsName || '',
        categoryKey: '', listFen: listFen, deductFen: 0, loveDeductFen: 0,
        amountFen: listFen, sourceLevel: 'L1', chain: [],
        supplierFen: supplierFen, platformFen: platformFen, promoterFen: promoterFen,
        poolFen: 0, roundingFen: 0, roundingOwner: -1,
        selfShareRateBp: null, referrerRateBp: null, loveRate: null,
      });
    });
    if (!lines.length) return;

    // 行级已经平了，整单直接用行合计，避免再算一次引入尾差
    const splitSum = sumSupplier + sumPlatform + sumPromoter;
    const stamp = o.createTime || '2026-09-01 00:00:00';
    out.push({
      orderNo: String(o.orderNo),
      userId: Number(o.userId || 0),
      shopId: Number(o.shopId || 0),
      amountFen: splitSum,
      freightFen: Number(o.freightAmount || 0),
      // 行合计与实付货款的差额；演示订单无整单优惠，恒为 0
      amountMismatchFen: splitSum - goodsFen,
      supplierFen: sumSupplier,
      platformFen: sumPlatform,
      promoterFen: sumPromoter,
      poolFen: 0,
      noReferrerOwner: '',
      roundingFen: 0,
      subsidyFen: 0,
      loveSubsidyFen: 0,
      selfBuy: false,
      loveRate: null,
      settleDays: 7,
      status: 1,
      version: 0,
      chain: [],
      lines: lines,
      createTime: stamp,
      updateTime: stamp,
    });
  });
  return out;
}

/**
 * 给已支付订单补 order_in 收单入账分录。
 *
 * 为什么要补：资金对账第三层的规则是「每笔已支付订单必须有且仅有一笔 order_in 收单入账」，
 * 一笔都没有报「缺少收单入账」（严重级），多于一笔报「重复收单」（余额被重复放大）。
 *
 * 为什么必须追加在末尾、并从末条余额接着累加
 * ----------------------------------------
 * platformLedger 每条都带 `balanceFen`（截至本条的平台余额），对账会校验
 * 「Σ(方向×金额) 是否等于末条余额」。中间插入会打断累加链 → 触发「借贷链不平」（严重级）。
 * 追加在末尾并顺着末条余额累加，两个值同步增长，链条恒平。
 */
function withOrderInLedger(base, orders) {
  const list = (base || []).map(function (r) { return Object.assign({}, r); });
  // 台账里是手写的演示分录，其中两笔订单（20260927151220 / 20260928150231）已经自带 order_in。
  // 不跳过它们就会变成「同一订单两笔收单」→ 对账报「余额被重复放大」（严重级）。
  const hasOrderIn = {};
  list.forEach(function (r) {
    if (r.bizType === 'order_in' && Number(r.direction) === 1) {
      hasOrderIn[String(r.orderNo || '')] = true;
    }
  });
  let balance = list.length ? Number(list[list.length - 1].balanceFen || 0) : 0;
  let seqId = list.reduce(function (m, r) { return Math.max(m, Number(r.id || 0)); }, 0);
  (orders || []).forEach(function (o) {
    if (DEMO_PAID_STATUS.indexOf(Number(o.status)) === -1) return;
    if (hasOrderIn[String(o.orderNo)]) return;
    const amountFen = Number(o.payAmount || 0);
    if (amountFen <= 0) return;
    balance += amountFen;
    seqId += 1;
    const first = (o.items || [])[0] || {};
    list.push({
      id: seqId,
      bizType: 'order_in',
      orderNo: String(o.orderNo),
      shopId: Number(o.shopId || 0),
      userId: 0,
      direction: 1,
      amountFen: amountFen,
      balanceFen: balance,
      reverseOf: 0,
      remark: '收单入账：' + (first.goodsName || '订单商品'),
      createTime: o.createTime || '2026-09-01 00:00:00',
    });
  });
  return list;
}

function buildSeed() {
  const built = buildGoods();
  const orders = buildOrders();
  const income = FARMER_INCOME_SEED.map(function (r, i) {
    return {
      incomeId: i + 1,
      farmerId: 1,
      orderNo: r.orderNo,
      date: r.date,
      goodsName: r.goodsName,
      spec: r.spec,
      qty: r.qty,
      amountFen: r.amountFen,
      incomeFen: Math.round(r.amountFen * 0.68),
      settleStatus: r.settleStatus,
      settleDate: r.settleDate,
    };
  });

  const DAY = 86400000;
  const ago = function (ms) { return Date.now() - ms; };
  const agoText = function (ms) { return require('./util').formatTime(Date.now() - ms, 'YYYY-MM-DD HH:mm:ss'); };

  /** 助残专区内容（运营后台录入 → 一级审核 → 发布） */
  const contents = [
    {
      id: 1, title: '张大姐的竹编人生', contentType: '助残手作故事',
      coverImage: IMG.charity2, body: '张大姐因肢体残疾，从 2018 年开始学习竹编，如今带动周边 6 户残疾人家庭一起做手作……（运营后台录入，一级审核后发布）',
      farmerId: 8, readCount: 23000, status: 1, auditStatus: 1, auditBy: '运营管理员',
      auditTime: agoText(15 * DAY), publishTime: agoText(14 * DAY), submitBy: '运营专员', createTime: agoText(16 * DAY),
    },
    {
      id: 2, title: '丰收季 · 十八洞村番茄熟了', contentType: '农户故事',
      coverImage: IMG.charity1, body: '十八洞村的高山番茄进入采收季，李大哥家庭农场今年扩种 12 亩……',
      farmerId: 1, readCount: 18000, status: 1, auditStatus: 1, auditBy: '运营管理员',
      auditTime: agoText(12 * DAY), publishTime: agoText(11 * DAY), submitBy: '运营专员', createTime: agoText(13 * DAY),
    },
    {
      id: 3, title: '助残增收 · 9 月公益报告', contentType: '专题报告',
      coverImage: IMG.banner2, body: '9 月累计带动助残增收 128 万元，覆盖 12 个乡村……（草稿，待提交审核）',
      farmerId: null, readCount: 9000, status: 0, auditStatus: 0, auditBy: '', auditTime: '',
      publishTime: '', submitBy: '运营管理员', createTime: agoText(2 * DAY),
    },
  ];

  /** T+1 结算单（按已认证农户生成） */
  const settlements = FARMERS.filter(function (f) { return f.certStatus === 1; }).map(function (f, i) {
    const incomeFen = Math.round(f.incomeTotal * 0.28);
    const deductDebtFen = i === 1 ? 12000 : 0;
    const status = i < 2 ? 3 : i < 4 ? 2 : 0;
    return {
      settlementNo: 'JS202609' + String(10 + i).padStart(2, '0') + '00' + (i + 1),
      farmerId: f.farmerId,
      farmerName: f.name,
      periodStart: agoText(32 * DAY).slice(0, 10),
      periodEnd: agoText(2 * DAY).slice(0, 10),
      orderCount: 3 + i * 2,
      incomeFen: incomeFen,
      deductDebtFen: deductDebtFen,
      actualFen: incomeFen - deductDebtFen,
      status: status,
      voucherUrl: status === 3 ? IMG.honey : '',
      remark: status === 3 ? '已按协议月结打款' : '',
      operatorId: status === 3 ? 1 : null,
      settleTime: status === 3 ? agoText(1 * DAY) : '',
      createTime: agoText(2 * DAY),
    };
  });

  /** 欠款挂账（Q18/Q21：已结算后退款 → 下期结算批量抵扣） */
  const debts = [
    {
      id: 1, farmerId: 2, farmerName: '王阿姨蔬菜基地', orderNo: orders[0] ? orders[0].orderNo : '20260900100',
      refundNo: 'TK202609001', amountFen: 12000, status: 1,
      deductSettlementNo: settlements[1] ? settlements[1].settlementNo : '', createTime: agoText(3 * DAY),
    },
    {
      id: 2, farmerId: 5, farmerName: '刘姐生态养殖场', orderNo: orders[1] ? orders[1].orderNo : '20260900101',
      refundNo: 'TK202609002', amountFen: 8800, status: 0, deductSettlementNo: '', createTime: agoText(2 * DAY),
    },
  ];

  /** 运营端站内信（认证 / 订单 / 资金 3 类） */
  const adminMessages = [
    { id: 1, type: 'cert', title: '1 位农户认证待审核', content: '孙叔山货坊 · 提交于 2 天前', link: '/farmer', readFlag: false, createTime: agoText(2 * DAY) },
    { id: 2, type: 'order', title: '2 笔订单待发货', content: '最早 2026-09-28 下单 · 超时 1 笔', link: '/fulfill', readFlag: false, createTime: agoText(1 * DAY) },
    { id: 3, type: 'order', title: '1 笔订单已超 24 小时未接单', content: '订单号 20260928002，请尽快处理', link: '/fulfill', readFlag: false, createTime: agoText(5 * 3600000) },
    { id: 4, type: 'fund', title: '结算单已生成', content: '本期结算单共 6 笔，含 1 笔欠款抵扣', link: '/settlement', readFlag: false, createTime: agoText(1 * DAY) },
    { id: 5, type: 'cert', title: '农户认证已通过', content: '李大哥家庭农场 · 已短信通知农户', link: '/farmer', readFlag: true, createTime: agoText(10 * DAY) },
    { id: 6, type: 'order', title: '售后申请待处理', content: '订单 202609xxxxx 申请仅退款', link: '/order', readFlag: true, createTime: agoText(3 * DAY) },
    { id: 7, type: 'fund', title: '打款回执已上传', content: '结算单 ' + (settlements[0] ? settlements[0].settlementNo : '') + ' 已标记已结算', link: '/settlement', readFlag: true, createTime: agoText(1 * DAY) },
  ];

  /** 审计日志（只 INSERT；同时带 C 端兼容字段） */
  const auditLogs = [
    {
      id: 1, logId: 1, adminId: 1, adminName: '超级管理员', module: '履约管理', action: '自提核销',
      targetId: orders[3] ? orders[3].orderNo : '', targetDesc: '自提核销（自提码 4321）',
      beforeJson: '{"status":2}', afterJson: '{"status":3}', ip: '10.10.1.21', location: '内网',
      createTime: agoText(2 * DAY), target: '自提核销（自提码 4321）', detail: '自提核销', time: ago(2 * DAY),
      timeText: agoText(2 * DAY),
    },
    {
      id: 2, logId: 2, adminId: 2, adminName: '运营管理员', module: '商品管理', action: '下架',
      targetId: '6', targetDesc: '野生黑木耳 250g', beforeJson: '{"status":1}', afterJson: '{"status":0}',
      ip: '10.10.1.35', location: '内网', createTime: agoText(3 * DAY), target: '野生黑木耳 250g',
      detail: '下架', time: ago(3 * DAY), timeText: agoText(3 * DAY),
    },
    {
      id: 3, logId: 3, adminId: 1, adminName: '超级管理员', module: '农户管理', action: '审核通过',
      targetId: '1', targetDesc: '李大哥家庭农场', beforeJson: '{"certStatus":0}', afterJson: '{"certStatus":1}',
      ip: '10.10.1.21', location: '内网', createTime: agoText(10 * DAY), target: '李大哥家庭农场',
      detail: '审核通过', time: ago(10 * DAY), timeText: agoText(10 * DAY),
    },
    {
      id: 4, logId: 4, adminId: 2, adminName: '运营管理员', module: '助残专区', action: '发布内容',
      targetId: '1', targetDesc: '张大姐的竹编人生', beforeJson: '{"status":0}', afterJson: '{"status":1}',
      ip: '10.10.1.35', location: '内网', createTime: agoText(14 * DAY), target: '张大姐的竹编人生',
      detail: '发布内容', time: ago(14 * DAY), timeText: agoText(14 * DAY),
    },
    {
      id: 5, logId: 5, adminId: 1, adminName: '超级管理员', module: '结算管理', action: '标记已结算',
      targetId: settlements[0] ? settlements[0].settlementNo : '', targetDesc: '李大哥家庭农场 结算单',
      beforeJson: '{"status":2}', afterJson: '{"status":3}', ip: '10.10.1.21', location: '内网',
      createTime: agoText(1 * DAY), target: '李大哥家庭农场 结算单', detail: '标记已结算', time: ago(1 * DAY),
      timeText: agoText(1 * DAY),
    },
  ];

  /** 材料访问记录（敏感操作留痕） */
  const materialLogs = [
    {
      id: 1, logId: 1, farmerId: 6, farmerName: '孙叔山货坊', adminId: 3, adminName: '农户审核员',
      materialType: 'id_card', materialName: '身份证正面.jpg', action: 'view', purpose: '农户认证审核',
      ip: '10.10.2.11', location: '内网', createTime: agoText(2 * DAY - 3600000),
      time: ago(2 * DAY - 3600000), timeText: agoText(2 * DAY - 3600000),
    },
    {
      id: 2, logId: 2, farmerId: 6, farmerName: '孙叔山货坊', adminId: 3, adminName: '农户审核员',
      materialType: 'disability_card', materialName: '残疾人证.jpg', action: 'view', purpose: '农户认证审核',
      ip: '10.10.2.11', location: '内网', createTime: agoText(2 * DAY - 3620000),
      time: ago(2 * DAY - 3620000), timeText: agoText(2 * DAY - 3620000),
    },
  ];

  return {
    meta: { createdAt: Date.now(), version: '1.0.0' },
    categories: productCatalog.CATEGORIES.map(function (category) {
      const image = {
        veg: IMG.catVeg, fruit: IMG.catFruit, grain: IMG.catGrain, egg: IMG.catEgg,
        dry: IMG.catDry, honey: IMG.catHoney, hand: IMG.catHand,
      }[category.categoryKey];
      return Object.assign({}, category, {
        heroImage: image || IMG.catVeg,
        qualificationPolicyCode: category.natureCode === 'processed_food' ? 'processed_food' : '',
      });
    }),
    // 多租户字段默认值：种子农户未绑定任何小程序用户，残疾等级未填（0）
    farmers: FARMERS.map(function (f) {
      return Object.assign({ userId: 0, disabilityLevel: 0 }, f);
    }),
    goods: built.goods,
    skus: built.skus,
    // 商品评价：详情页「商品评价(X) · 好评率 XX%」与列表卡片的评分口径都读这里
    reviews: buildReviews(built.goods),
    // 违禁词库（2026-11-16）：运营可维护，商品保存时按启用词校验
    bannedWords: bannedWords.seedRows(),
    banners: BANNERS,
    charityZone: CHARITY_ZONE,
    addresses: ADDRESSES,
    messages: MESSAGES,
    hotKeywords: HOT_KEYWORDS,
    users: [Object.assign({}, USER)], // 多用户改造（A3）：mp_users 是真集合，原单实体 user 已退役
    // ---- 内容与荣誉（E 批次）----
    // 图片曝光卡已下线；该集合只承载视频加热订单（ad=true）。
    exposures: [],
    leads: [],
    // ---- 内容与荣誉（F 批次）：拍摄任务（素材线下传，台账起步为空）----
    shootTasks: [],
    // ---- 内容与荣誉（F 批次）：爱心捐赠台账 ----
    donations: [],
    // 风控事件（P0 2026-11-30）：商家自捐拦截台账，新库为空（拦截发生在运行期）
    riskEvents: [],
    durationOrders: [],
    certificates: [],
    // 勋章（批次 G）：点亮记录，medal.js 幂等授予
    medals: [],
    // 跨端一致性（2026-11-03）：状态流水 / 库存回滚流水
    orderStatusLogs: [],
    stockRollbackLogs: [],
    roles: ROLES,
    adminUsers: ADMIN_USERS,
    orders: orders,
    carts: [],           // 服务端购物车：{ cartId, userId, goodsId, skuId, qty, checked }
    farmerSelf: Object.assign({}, FARMER_SELF),
    farmerIncome: income,
    materialLogs: materialLogs,
    contents: contents,
    charityProjects: [],
    settlements: settlements,
    debts: debts,
    adminMessages: adminMessages,
    auditLogs: auditLogs,
    idempotents: {},
    trackEvents: [],
    paymentTransactions: [],
    paymentNotifyEvents: [],
    // 退款流水：20260928150231 取消订单后原路退款，与平台台账 #8（refund_out ¥25.60）一一对应。
    // 缺这一条，资金对账会报「台账退款出账找不到退款单」——台账出了钱，却找不到这笔退款申请。
    refundTransactions: [{
      id: 1,
      refundNo: 'TK20260928150231',
      outRefundNo: 'TK20260928150231',
      orderNo: '20260928150231',
      outTradeNo: '',
      transactionId: '',
      amountFen: 2560,
      status: 'refunded',
      reason: '用户取消订单',
      channelRefundId: '',
      notifyEventId: '',
      stateHistory: [],
      successTime: Date.now() - 56 * DAY,
      createTime: Date.now() - 57 * DAY,
      updateTime: Date.now() - 56 * DAY,
    }],
    storyVideos: [],
    storyVideoGoods: [],
    farmerQualifications: [],
    goodsQualificationBindings: [],
    // v0.4 社区电商
    shops: SHOPS,
    farmerStores: [],
    pickupPoints: [],
    freightTemplates: [{
      id: 1, name: '标准快递（满 49 包邮）', baseFeeFen: 300, freeThresholdFen: 4900,
      minOrderFen: 0, remoteProvinces: ['新疆', '西藏', '内蒙古', '青海', '宁夏', '海南'],
      remoteSurchargeFen: 800, enabled: true,
      createTime: '2026-10-29 00:00:00', updateTime: '2026-10-29 00:00:00',
    }],
    distributors: [
      { userId: 2, inviterUserId: 0, inviteCode: 'XZ2026', distLevel: 1, totalCommissionFen: 628, withdrawableFen: 0, status: 1, createTime: '2026-09-20 10:00:00' },
    ],
    commissionRecords: COMMISSION_RECORDS,
    merchantSettlements: [],
    platformLedger: withOrderInLedger(PLATFORM_LEDGER, orders),
    // 商家代管人（plans/009）：新库为空，未绑定任何代管人
    merchantMembers: [],
    merchantInvites: [],
    // 分账配置版本记录（只增不删；初始为空 = 未配置，分账走挂起）
    settlementConfigs: [],
    // 结算快照（一单一快照，下单时定格）
    // 6 笔已支付的历史订单必须有口径完整的快照，否则资金对账会常驻 12 条告警（见 demoSettlementSnapshots）
    settlementSnapshots: demoSettlementSnapshots(orders),
    // 爱心值账户与全量流水（存量爱心数据只读展示，不迁移）
    loveAccounts: [],
    careLogs: [],
    follows: [],
    loveTransactions: [],
    // 爱心值兑换单（换零钱）：新库为空，运营端列表空态即正常
    loveExchanges: [],
    // 兼容旧数据：已认证农户的材料在合规期内删除
    farmerMaterials: FARMERS.map(function (f) {
      return {
        farmerId: f.farmerId,
        certStatus: f.certStatus,
        submitTime: Date.now() - (30 + f.farmerId) * 24 * 3600 * 1000,
        auditTime: Date.now() - (28 + f.farmerId) * 24 * 3600 * 1000,
        auditReason: '',
        materialDeleted: f.certStatus === 1,
        materials: f.certStatus === 1
          ? []
          : [
              { type: 'id_card', name: '身份证正面.jpg', uploadTime: Date.now() - (30 + f.farmerId) * 24 * 3600 * 1000 },
              { type: 'disability_card', name: '残疾人证.jpg', uploadTime: Date.now() - (30 + f.farmerId) * 24 * 3600 * 1000 },
              { type: 'food_license', name: '食品经营许可证.jpg', uploadTime: Date.now() - (30 + f.farmerId) * 24 * 3600 * 1000 },
            ],
      };
    }),
    seq: {
      address: 100, order: 100, message: 100, materialLog: 100, cart: 100, auditLog: 100,
      goods: 100, banner: 100, content: 100, role: 100, admin: 100, settlement: 100, debt: 100,
      adminMessage: 100,
      // 社区电商 v0.4 号段（批次 4 起 pickup 序列已随自提下线删除）
      shop: 100, agent: 100, commission: 0, platformLedger: 0,
      settlementConfig: 100, loveTx: 0,
      farmer: 100, farmerIncome: 100, payment: 0, refund: 0,
      storyVideo: 0, review: 0, bannedWord: 0,
      // 商家代管（plans/009）：主键在应用侧分配（同 goods / address 的做法）。
      // 表上虽然带 AUTO_INCREMENT，但 MySQL 驱动只写「有主键的脏实体」，
      // 靠数据库自增的表在 push 那一刻还拿不到 id，脏标记会落空 → 静默不落库。
      merchantMember: 0, merchantInvite: 0,
    },
  };
}

// ROLES / ADMIN_USERS 一并导出：启动自检（app.js seedDriftSelfCheck）拿它们与
// 库中实际数据比对 —— P1-12 教训：AU 角色曾只在手工 SQL 里，seed 灌出的库没有它，
// 商家端「安静地不工作」。种子只留 seed.js 一个源，漂移靠启动自检当场暴露。
module.exports = {
  buildSeed, IMG, CATEGORIES: productCatalog.CATEGORIES,
  FARMERS, SHOPS, RAW_GOODS, COMMUNITY_GOODS, ROLES, ADMIN_USERS,
};
