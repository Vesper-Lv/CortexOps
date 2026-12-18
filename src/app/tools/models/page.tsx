import { ModelsDashboard } from "@/components/tools/models-dashboard";
import { loadModelsMonitorData } from "@/server/services/modelsMonitor";

export const dynamic = "force-dynamic";

export default async function ModelsToolPage() {
  const data = await loadModelsMonitorData();

  return (
    <section className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">Tools</p>
        <h2 className="mt-2 text-3xl font-semibold text-foreground">Models Monitor</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          11 家主流模型厂商双币种（USD / 约合 RMB）价格与上下文监控，常规小版本迭代与调价分流至此，不占用每日早报坑位。
        </p>
      </div>
      <ModelsDashboard data={data} cutoff14d={data.cutoff14d} />
    </section>
  );
}
