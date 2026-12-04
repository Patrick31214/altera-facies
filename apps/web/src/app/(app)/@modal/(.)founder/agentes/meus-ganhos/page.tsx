import { MyEarningsLoader } from '@/features/growth/LeadsScreen/MyEarningsLoader';

export default async function InterceptedMyEarnings({ searchParams }: PageProps<'/founder/agentes/meus-ganhos'>) {
  return <MyEarningsLoader mode="intercepted" searchParams={await searchParams} />;
}
