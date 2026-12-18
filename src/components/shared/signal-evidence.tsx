import type { SignalView } from "@/server/services/dailyView";

type Evidence = Pick<SignalView, "metadataPending" | "sourceStatus" | "sourceReason" | "sourceCheckedAt" | "historicalLimitation">;

const sourceLabels: Record<string, string> = {
  verified_content: "原文内容已核验",
  unverified: "原文待核验",
  transport_error: "暂时无法连接原文",
  login_required: "原文需登录",
  redirect_error: "原文链接跳转失败",
  access_denied: "原文访问受限",
  content_unavailable: "未获取到原文正文",
  rate_limit: "原文访问频率受限",
  server_error: "原文站点暂时出错"
};

const checkedTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "short"
});

export function SignalEvidence({ item }: { item: Evidence }) {
  const checkedAt = Date.parse(item.sourceCheckedAt ?? "");
  return (
    <div className="mt-2 text-xs text-muted-foreground">
      <div className="flex flex-wrap gap-2">
        <span className="rounded bg-muted px-2 py-0.5">
          {Object.hasOwn(sourceLabels, item.sourceStatus) ? sourceLabels[item.sourceStatus] : "原文待核验"}
        </span>
        {item.metadataPending && <span className="rounded bg-muted px-2 py-0.5">元数据待补全</span>}
      </div>
      {item.sourceReason && <p className="mt-1">{item.sourceReason}</p>}
      {Number.isFinite(checkedAt) && <p className="mt-1">核验时间 {checkedTime.format(checkedAt)}（北京时间）</p>}
      {item.historicalLimitation && <p className="mt-1">原文可访问性按补核时的结果记录。</p>}
    </div>
  );
}
