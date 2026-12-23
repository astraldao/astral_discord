// Keep remote error bodies, identifiers and exceptions outside the ledger and UI.
const stages={web:'Web調査',rank:'候補の比較',dialogue:'希望の読み取り',luna:'制限の案内'};
const guidance={
  legacyBilled:'応答の使用量は取得済みです。結果を採用できなかった詳しい理由は旧版に記録されていません。',
  legacyUnknown:'使用量が不明で予約額を保持しています。中断や通信エラーなどの区別は旧版の記録からできません。',
  auth:'認証エラー（401）。ホストのキー設定と有効期限を確認し、変更後はホスト全体を再起動してください。',
  access:'アクセス拒否（403）。OpenAIのプロジェクトとキーの権限を確認してください。',
  model:'指定モデルが見つからないか、利用できません。プロジェクトのモデル利用権限を確認してください。',
  missing:'接続先が見つかりません（404）。APIとモデルの提供状況を確認してください。',
  quota:'OpenAIの利用枠が不足しています。APIの残高と利用上限を確認してください。',
  rate:'APIの利用制限（429）。OpenAIの利用枠と短時間のリクエスト数を確認してください。',
  request:'リクエストが拒否されました。モデルの対応機能とBotの更新を確認してください。',
  provider:'API側の処理エラーです。サービスの稼働状況を確認してください。',
  network:'APIと通信できませんでした。ホストからの外部接続を確認してください。',
  timeout:'応答が制限時間内に届きませんでした。時間を置いてお試しください。',
  incomplete:'回答が途中で終了しました。条件を絞ってお試しください。',
  length:'回答が出力上限に達しました。システムや時間を指定して候補を絞ってください。',
  usage:'使用量を確認できず、予約額を保持しています。請求記録を確認してください。',
  bounds:'使用量または料金区分が想定の範囲を外れました。請求記録を確認してください。',
  tool:'Web調査の完了を確認できませんでした。モデルの検索機能を確認してください。',
  source:'公式の出典を照合できず、作品の登録を見送りました。',
  catalog:'作品の項目や安全性を確認できず、登録を見送りました。',
  response:'回答形式を確認できませんでした。繰り返す場合はBotの更新を確認してください。',
};
export function httpIssue(status,error){
  if(status===401)return 'auth';
  if(status===408||status===504)return 'timeout';
  if(status>=500)return 'provider';
  if(error?.code==='insufficient_quota'||error?.type==='insufficient_quota'||error?.code==='billing_hard_limit_reached')return 'quota';
  if(error?.code==='model_not_found')return 'model';
  if(status===403)return 'access';
  if(status===404)return 'missing';
  if(status===429)return 'rate';
  return 'request';
}
export function safeIssue(code){
  return typeof code==='string'&&Object.hasOwn(guidance,code)?code:'response';
}
export function describeFailure({kind,code}){
  const stage=Object.hasOwn(stages,kind)?stages[kind]:'外部処理';
  return `${stage} · ${guidance[safeIssue(code)]}`;
}
