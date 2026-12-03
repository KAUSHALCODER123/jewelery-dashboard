import devanagariFont from '../assets/fonts/noto-sans-devanagari.woff2?inline'
import gujaratiFont from '../assets/fonts/noto-sans-gujarati.woff2?inline'

type RegionalLanguage = 'hi' | 'gu' | 'mr'
export type PrintSettings = { print_language?: string; print_bilingual?: string }
type Label = { en: string } & Record<RegionalLanguage, string>

// English wording also identifies the label so existing templates keep their
// exact spelling, punctuation, and custom headings in English.
const labels: [string, string, string, string][] = [
  ['TAX INVOICE', 'कर चालान', 'કર ઇન્વૉઇસ', 'कर चलन'],
  ['ESTIMATE', 'अनुमान पत्र', 'અંદાજપત્ર', 'अंदाजपत्रक'],
  ['PURCHASE BILL', 'खरीद बिल', 'ખરીદી બિલ', 'खरेदी बिल'],
  ['OLD GOLD PURCHASE', 'पुराना सोना खरीद', 'જૂના સોનાની ખરીદી', 'जुने सोने खरेदी'],
  ['RECEIPT', 'भुगतान रसीद', 'ચુકવણીની રસીદ', 'पैसे मिळाल्याची पावती'],
  ['METAL EXCHANGE', 'धातु की अदला-बदली', 'ધાતુની આપ-લે', 'धातूची अदलाबदल'],
  ['Invoice', 'बिल', 'બિલ', 'बिल'],
  ['Purchase', 'खरीद', 'ખરીદી', 'खरेदी'],
  ['Receipt', 'रसीद', 'રસીદ', 'पावती'],
  ['Old Gold', 'पुराना सोना', 'જૂનું સોનું', 'जुने सोने'],
  ['Bill No', 'बिल नं.', 'બિલ નં.', 'बिल क्र.'],
  ['Receipt No', 'रसीद नं.', 'રસીદ નં.', 'पावती क्र.'],
  ['Manual No', 'हाथ का बिल नं.', 'હાથના બિલનો નં.', 'हातबिल क्र.'],
  ['Purchase Inv', 'खरीद बिल नं.', 'ખરીદી બિલ નં.', 'खरेदी बिल क्र.'],
  ['Supplier Bill', 'सप्लायर का बिल', 'સપ્લાયરનું બિલ', 'पुरवठादाराचे बिल'],
  ['Date', 'तारीख', 'તારીખ', 'दिनांक'],
  ['Name', 'नाम', 'નામ', 'नाव'],
  ['Address', 'पता', 'સરનામું', 'पत्ता'],
  ['Phone', 'फ़ोन', 'ફોન', 'फोन'],
  ['Ph', 'फ़ोन', 'ફોન', 'फोन'],
  ['Contact No.', 'संपर्क नं.', 'સંપર્ક નં.', 'संपर्क क्र.'],
  ['Email', 'ईमेल', 'ઈમેલ', 'ईमेल'],
  ['City', 'शहर', 'શહેર', 'शहर'],
  ['State', 'राज्य', 'રાજ્ય', 'राज्य'],
  ['Pincode', 'पिन कोड', 'પિન કોડ', 'पिन कोड'],
  ['Customer', 'ग्राहक', 'ગ્રાહક', 'ग्राहक'],
  ['Cash Customer', 'नकद ग्राहक', 'રોકડ ગ્રાહક', 'रोख ग्राहक'],
  ['Supplier', 'सप्लायर', 'સપ્લાયર', 'पुरवठादार'],
  ['Received From', 'इनसे मिला', 'આમની પાસેથી મળ્યા', 'यांच्याकडून मिळाले'],
  ['Payment', 'भुगतान', 'ચુકવણી', 'भरणा'],
  ['Payment Mode', 'भुगतान का तरीका', 'ચુકવણીની રીત', 'भरण्याची पद्धत'],
  ['Reference', 'संदर्भ नं.', 'સંદર્ભ નં.', 'संदर्भ क्र.'],
  ['CREDIT', 'उधार', 'ઉધાર', 'उधार'],
  ['CASH', 'नकद', 'રોકડ', 'रोख'],
  ['Cash', 'नकद', 'રોકડ', 'रोख'],
  ['Card', 'कार्ड', 'કાર્ડ', 'कार्ड'],
  ['Cheque', 'चेक', 'ચેક', 'चेक'],
  ['Bank', 'बैंक', 'બૅંક', 'बँक'],
  ['Other', 'अन्य', 'અન્ય', 'इतर'],
  ['UPI', 'UPI', 'UPI', 'UPI'],
  ['NEFT', 'NEFT', 'NEFT', 'NEFT'],
  ['RTGS', 'RTGS', 'RTGS', 'RTGS'],
  ['IMPS', 'IMPS', 'IMPS', 'IMPS'],
  ['By', 'भुगतान', 'ચુકવણી', 'भरणा'],
  ['By Hand', 'इनके हाथ से', 'આમના હાથે', 'यांच्या हस्ते'],
  ['Paid By', 'भुगतान का तरीका', 'ચુકવણીની રીત', 'भरण्याची पद्धत'],
  ['NO', 'क्र.', 'ક્ર.', 'क्र.'],
  ['Item Name', 'वस्तु का नाम', 'વસ્તુનું નામ', 'वस्तूचे नाव'],
  ['Description', 'विवरण', 'વિગત', 'तपशील'],
  ['Particulars', 'विवरण', 'વિગત', 'तपशील'],
  ['Metal', 'धातु', 'ધાતુ', 'धातू'],
  ['Gold', 'सोना', 'સોનું', 'सोने'],
  ['Silver', 'चाँदी', 'ચાંદી', 'चांदी'],
  ['Platinum', 'प्लैटिनम', 'પ્લેટિનમ', 'प्लॅटिनम'],
  ['HSN', 'HSN', 'HSN', 'HSN'],
  ['HUID', 'HUID', 'HUID', 'HUID'],
  ['Purity', 'शुद्धता', 'શુદ્ધતા', 'शुद्धता'],
  ['Qty', 'संख्या', 'નંગ', 'नग'],
  ['Gr.Wt', 'कुल वजन', 'કુલ વજન', 'एकूण वजन'],
  ['Nt.Wt', 'शुद्ध वजन', 'ચોખ્ખું વજન', 'निव्वळ वजन'],
  ['Gross', 'कुल वजन', 'કુલ વજન', 'एकूण वजन'],
  ['Net', 'शुद्ध वजन', 'ચોખ्खું વજન', 'निव्वळ वजन'],
  ['Fine', 'खरी धातु का वजन', 'શુદ્ધ ધાતુનું વજન', 'शुद्ध धातूचे वजन'],
  ['Rate/10g', 'दर/10 ग्राम', 'ભાવ/10 ગ્રામ', 'दर/10 ग्रॅम'],
  ['Rate/g', 'दर/ग्राम', 'ભાવ/ગ્રામ', 'दर/ग्रॅम'],
  ['Rate (₹/g)', 'दर (₹/ग्राम)', 'ભાવ (₹/ગ્રામ)', 'दर (₹/ग्रॅम)'],
  ['Mkg', 'घड़ाई', 'ઘડામણ', 'घडणावळ'],
  ['Making', 'घड़ाई', 'ઘડામણ', 'घडणावळ'],
  ['Mkg Amt', 'घड़ाई की रकम', 'ઘડામણની રકમ', 'घडणावळीची रक्कम'],
  ['Making Amt', 'घड़ाई की रकम', 'ઘડામણની રકમ', 'घडणावळीची रक्कम'],
  ['St.Wt', 'पत्थर का वजन', 'પથ્થરનું વજન', 'खड्यांचे वजन'],
  ['Hallmark', 'हॉलमार्क', 'હૉલમાર્ક', 'हॉलमार्क'],
  ['Hallmark / Other Charges', 'हॉलमार्क / अन्य शुल्क', 'હૉલમાર્ક / અન્ય ચાર્જ', 'हॉलमार्क / इतर शुल्क'],
  ['Amount', 'रकम', 'રકમ', 'रक्कम'],
  ['Wst %', 'घट %', 'ઘટ %', 'घट %'],
  ['Fine+Wst', 'खरी धातु + घट', 'શુદ્ધ ધાતુ + ઘટ', 'शुद्ध धातू + घट'],
  ['by wt', 'वजन से', 'વજન પ્રમાણે', 'वजनानुसार'],
  ['Amount In Words', 'रकम शब्दों में', 'રકમ શબ્દોમાં', 'रक्कम अक्षरी'],
  ['Bank Details', 'बैंक का विवरण', 'બૅંકની વિગતો', 'बँकेचा तपशील'],
  ['Bank Name', 'बैंक का नाम', 'બૅંકનું નામ', 'बँकेचे नाव'],
  ['Account No', 'खाता नं.', 'ખાતા નં.', 'खाते क्र.'],
  ['Branch', 'शाखा', 'શાખા', 'शाखा'],
  ['IFSC Code', 'IFSC कोड', 'IFSC કોડ', 'IFSC कोड'],
  ['GST No', 'GST नं.', 'GST નં.', 'GST क्र.'],
  ['GST', 'GST', 'GST', 'GST'],
  ['CGST', 'CGST', 'CGST', 'CGST'],
  ['SGST', 'SGST', 'SGST', 'SGST'],
  ['IGST', 'IGST', 'IGST', 'IGST'],
  ['TCS', 'TCS', 'TCS', 'TCS'],
  ['Sub Tax', 'अतिरिक्त कर', 'વધારાનો કર', 'अतिरिक्त कर'],
  ['Basic', 'मूल रकम', 'મૂળ રકમ', 'मूळ रक्कम'],
  ['Basic Amt', 'मूल रकम', 'મૂળ રકમ', 'मूळ रक्कम'],
  ['Discount', 'छूट', 'છૂટ', 'सूट'],
  ['Less Discount', 'घटाएँ: छूट', 'ઓછી: છૂટ', 'वजा: सूट'],
  ['Less Deduction', 'घटाएँ: कटौती', 'ઓછી: કપાત', 'वजा: कपात'],
  ['Other Amount', 'अन्य रकम', 'અન્ય રકમ', 'इतर रक्कम'],
  ['Total', 'कुल', 'કુલ', 'एकूण'],
  ['Total Amount', 'कुल रकम', 'કુલ રકમ', 'एकूण रक्कम'],
  ['Bill Amount', 'बिल की रकम', 'બિલની રકમ', 'बिलाची रक्कम'],
  ['Purchase Amount', 'खरीद की रकम', 'ખરીદીની રકમ', 'खरेदीची रक्कम'],
  ['Old Gold Received', 'पुराना सोना मिला', 'જૂનું સોનું મળ્યું', 'जुने सोने मिळाले'],
  ['Old Gold Value', 'पुराने सोने की कीमत', 'જૂના સોનાની કિંમત', 'जुन्या सोन्याची किंमत'],
  ['Old Purchase Amt', 'पुराने सोने की रकम', 'જૂના સોનાની રકમ', 'जुन्या सोन्याची रक्कम'],
  ['Less Old Gold', 'घटाएँ: पुराना सोना', 'ઓછું: જૂનું સોનું', 'वजा: जुने सोने'],
  ['Amount Received', 'मिली रकम', 'મળેલી રકમ', 'मिळालेली रक्कम'],
  ['Paid Now', 'अभी दिए', 'હમણાં ચૂકવ્યા', 'आता दिलेली रक्कम'],
  ['Balance', 'बाकी', 'બાકી', 'बाकी'],
  ['Pending Balance', 'बाकी रकम', 'બાકી રકમ', 'बाकी रक्कम'],
  ['Gold Pending (g)', 'बाकी सोना (ग्राम)', 'બાકી સોનું (ગ્રામ)', 'बाकी सोने (ग्रॅम)'],
  ['Payable to Customer', 'ग्राहक को देने हैं', 'ગ્રાહકને ચૂકવવાના', 'ग्राहकाला द्यायचे'],
  ['Balance Due to Customer', 'ग्राहक को देना बाकी', 'ગ્રાહકને ચૂકવવાનું બાકી', 'ग्राहकाला देणे बाकी'],
  ['Balance Payable', 'देना बाकी', 'ચૂકવવાનું બાકી', 'देणे बाकी'],
  ['Khata Balance', 'खाते का बाकी', 'ખાતાની બાકી', 'खात्याची बाकी'],
  ['Supplier Khata', 'सप्लायर का खाता', 'સપ્લાયરનું ખાતું', 'पुरवठादाराचे खाते'],
  ['Dr', 'नामे', 'ઉધાર', 'नावे'],
  ['Cr', 'जमा', 'જમા', 'जमा'],
  ['Remark', 'टिप्पणी', 'નોંધ', 'शेरा'],
  ['Customer Sign', 'ग्राहक के हस्ताक्षर', 'ગ્રાહકની સહી', 'ग्राहकाची सही'],
  ['Supplier Sign', 'सप्लायर के हस्ताक्षर', 'સપ્લાયરની સહી', 'पुरवठादाराची सही'],
  ['For', 'अधिकृत हस्ताक्षर', 'અધિકૃત સહી', 'अधिकृत सही'],
  ['Terms', 'शर्तें', 'શરતો', 'अटी'],
  ['Thank you — visit again', 'धन्यवाद! फिर आइए', 'આભાર! ફરી પધારજો', 'धन्यवाद! पुन्हा या'],
  ['Material In — Received from Supplier', 'आवक — सप्लायर से मिला माल', 'આવક — સપ્લાયર પાસેથી મળેલો માલ', 'आवक — पुरवठादाराकडून मिळालेला माल'],
  ['Material Out — Returned to Supplier', 'जावक — सप्लायर को लौटाया माल', 'જાવક — સપ્લાયરને પરત કરેલો માલ', 'जावक — पुरवठादाराला परत केलेला माल'],
  ['In — Gross', 'आवक — कुल वजन', 'આવક — કુલ વજન', 'आवक — एकूण वजन'],
  ['In — Net', 'आवक — शुद्ध वजन', 'આવક — ચોખ્ખું વજન', 'आवक — निव्वळ वजन'],
  ['In — Fine', 'आवक — खरी धातु', 'આવક — શુદ્ધ ધાતુ', 'आवक — शुद्ध धातू'],
  ['Out — Gross', 'जावक — कुल वजन', 'જાવક — કુલ વજન', 'जावक — एकूण वजन'],
  ['Out — Net', 'जावक — शुद्ध वजन', 'જાવક — ચોખ્ખું વજન', 'जावक — निव्वळ वजन'],
  ['Out — Fine', 'जावक — खरी धातु', 'જાવક — શુદ્ધ ધાતુ', 'जावक — शुद्ध धातू'],
  ['Balance Fine', 'बाकी खरी धातु', 'બાકી શુદ્ધ ધાતુ', 'बाकी शुद्ध धातू'],
  ['Fine Metal Settlement', 'खरी धातु का हिसाब', 'શુદ્ધ ધાતુનો હિસાબ', 'शुद्ध धातूचा हिशेब'],
  ['Fine received', 'मिली खरी धातु', 'મળેલી શુદ્ધ ધાતુ', 'मिळालेला शुद्ध धातू'],
  ['Fine handed back', 'लौटाई खरी धातु', 'પરત કરેલી શુદ્ધ ધાતુ', 'परत केलेला शुद्ध धातू'],
  ['Paid in fine metal', 'खरी धातु में भुगतान', 'શુદ્ધ ધાતુમાં ચુકવણી', 'शुद्ध धातूत भरणा'],
  ['Fine due from supplier', 'सप्लायर से खरी धातु लेनी है', 'સપ્લાયર પાસેથી લેવાની શુદ્ધ ધાતુ', 'पुरवठादाराकडून येणे शुद्ध धातू'],
  ['Fine balance', 'बाकी खरी धातु', 'બાકી શુદ્ધ ધાતુ', 'बाकी शुद्ध धातू'],
  ['Less Material Returned', 'घटाएँ: लौटाया माल', 'ઓછો: પરત કરેલો માલ', 'वजा: परत केलेला माल'],
  ['Less Cash Paid', 'घटाएँ: दिया नकद', 'ઓછી: ચૂકવેલી રોકડ', 'वजा: दिलेली रोख रक्कम'],
  ['Less Paid in Fine', 'घटाएँ: दी गई खरी धातु', 'ઓછી: ચૂકવેલી શુદ્ધ ધાતુ', 'वजा: दिलेला शुद्ध धातू'],
  ['Goods received as recorded above. Weight is at the purity stated; wastage is the allowance agreed with the supplier and is added to the touch, not levied on it.',
    'ऊपर दर्ज माल मिला। वजन बताई गई शुद्धता का है। सप्लायर से तय घट टंच में जोड़ी गई है।',
    'ઉપર નોંધેલો માલ મળ્યો. વજન દર્શાવેલી શુદ્ધતા મુજબ છે. સપ્લાયર સાથે નક્કી કરેલી ઘટ ટચમાં ઉમેરેલી છે.',
    'वर नोंदवलेला माल मिळाला. वजन नमूद केलेल्या शुद्धतेनुसार आहे. पुरवठादाराशी ठरलेली घट टचमध्ये जोडली आहे.'],
  ['The above old gold has been received from the customer and valued on its weight and purity at the rate agreed on the day.',
    'ऊपर दर्ज पुराना सोना ग्राहक से मिला। उसकी कीमत वजन, शुद्धता और उस दिन तय दर के हिसाब से लगाई गई है।',
    'ઉપર નોંધેલું જૂનું સોનું ગ્રાહક પાસેથી મળ્યું. તેની કિંમત વજન, શુદ્ધતા અને તે દિવસે નક્કી થયેલા ભાવ પ્રમાણે છે.',
    'वर नमूद केलेले जुने सोने ग्राहकाकडून मिळाले. त्याची किंमत वजन, शुद्धता आणि त्या दिवशी ठरलेल्या दरानुसार लावली आहे.'],
  ['I/We hereby certify that my/our registration certificate under the GST Act is in force on the date on which the sale of goods specified in this tax invoice is made by me/us and that the transaction of sale has been effected by me/us and it shall be accounted for in the turnover of sales while filing of return and the due tax, if any, payable shall be paid.',
    'मैं/हम प्रमाणित करते हैं कि इस कर चालान में दर्ज माल की बिक्री की तारीख पर GST कानून के तहत मेरा/हमारा पंजीकरण प्रमाणपत्र वैध है। यह बिक्री मैंने/हमने की है। रिटर्न भरते समय इसे बिक्री के कुल कारोबार में शामिल किया जाएगा और देय कर, यदि कोई हो, चुकाया जाएगा।',
    'હું/અમે પ્રમાણિત કરીએ છીએ કે આ કર ઇન્વૉઇસમાં દર્શાવેલા માલના વેચાણની તારીખે GST કાયદા હેઠળ મારું/અમારું નોંધણી પ્રમાણપત્ર અમલમાં છે. આ વેચાણ મેં/અમે કર્યું છે. રિટર્ન ભરતી વખતે તે વેચાણના ટર્નઓવરમાં ગણાશે અને કોઈ કર બાકી હોય તો તે ચૂકવવામાં આવશે.',
    'मी/आम्ही प्रमाणित करतो की या कर चलनात नमूद केलेल्या मालाच्या विक्रीच्या दिवशी GST कायद्यानुसार माझे/आमचे नोंदणी प्रमाणपत्र वैध आहे. ही विक्री मी/आम्ही केली आहे. विवरणपत्र भरताना ती विक्रीच्या उलाढालीत धरली जाईल आणि देय कर असल्यास तो भरला जाईल.'],
  ['Scan to pay with any UPI app', 'किसी भी UPI ऐप से स्कैन करके भुगतान करें', 'કોઈ પણ UPI ઍપથી સ્કૅન કરીને ચૂકવો', 'कोणत्याही UPI ॲपने स्कॅन करून पैसे भरा'],
  ['Scan with any UPI app for future payments', 'आगे भुगतान करने के लिए किसी भी UPI ऐप से स्कैन करें', 'આગળની ચુકવણી માટે કોઈ પણ UPI ઍપથી સ્કૅન કરો', 'पुढील भरण्यासाठी कोणत्याही UPI ॲपने स्कॅन करा'],
  ['Scan to pay {amount} with any UPI app', 'किसी भी UPI ऐप से स्कैन करके {amount} का भुगतान करें', 'કોઈ પણ UPI ઍપથી સ્કૅન કરીને {amount} ચૂકવો', 'कोणत्याही UPI ॲपने स्कॅन करून {amount} भरा'],
]

export const PRINT_LABELS: Readonly<Record<string, Label>> =
  Object.fromEntries(labels.map(([en, hi, gu, mr]) => [en, { en, hi, gu, mr }]))

const escape = (value: unknown) => String(value ?? '').replace(/[&<>"]/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]!))

export function printLanguage(settings?: PrintSettings) {
  const code = settings?.print_language
  const regional = code === 'hi' || code === 'gu' || code === 'mr' ? code : null
  const bilingual = regional && settings?.print_bilingual !== '0'
  const below = (english: string) => `<span class="print-en">${escape(english)}</span>`
  const label = (english: string, vars: Record<string, string> = {}, original = english) => {
    const format = (text: string) => text.replace(/\{(\w+)\}/g, (match, key) => vars[key] ?? match)
    const local = regional && Object.hasOwn(PRINT_LABELS, english) && PRINT_LABELS[english][regional]
    if (!local) return escape(format(original))
    return escape(format(local)) + (bilingual && local !== english ? below(format(original)) : '')
  }
  const title = (english: string) =>
    escape(regional && Object.hasOwn(PRINT_LABELS, english) ? PRINT_LABELS[english][regional] : english)
  const value = (english: unknown, local: unknown) => {
    const name = String(local ?? '').trim()
    if (!regional || !name) return escape(english)
    return escape(name) + (bilingual && english && name !== english ? below(String(english)) : '')
  }
  const font = regional === 'gu' ? gujaratiFont : devanagariFont
  const range = regional === 'gu' ? 'U+0951-0952,U+0964-0965,U+0A80-0AFF' : 'U+0900-097F,U+1CD0-1CF4,U+1CF7-1CF9,U+A8E0-A8FF,U+11B00-11B0A'
  const css = regional ? `
  @font-face { font-family: "Noto Print"; src: url("${font}") format("woff2"); font-weight: 400 700;
    unicode-range: ${range},U+200C-200D,U+20B9,U+25CC,U+A830-A839; }
  body { font-family: "Noto Print", "Nirmala UI", "Mangal", "Shruti", "Segoe UI", Arial, sans-serif; }
  th { overflow-wrap: anywhere; }
  .print-en { display: block; font-size: 0.8em; font-weight: normal; line-height: 1.15; }
  ` : ''
  return { regional, label, title, value, css }
}

export type PrintLanguage = ReturnType<typeof printLanguage>
