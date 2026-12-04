'use client';

/**
 * Nacre gallery — a development tool mounted by the web app at /dev/ui (development builds only).
 * It renders every component with its variants and states in both themes. Section headings are dev-only
 * English labels; every component string still comes from the UI message catalog (switch the locale at the top).
 * The sample names and figures below are illustrative demo content for this tool only.
 */

import {
  Bell,
  CalendarBlank,
  ChartLineUp,
  ChatCircle,
  Copy,
  Cube,
  CurrencyCircleDollar,
  DotsThree,
  FirstAidKit,
  Gear,
  House,
  Lifebuoy,
  Package,
  PencilSimple,
  Plus,
  Question,
  Sparkle,
  Stack,
  Trash,
  Users,
  Warning,
  WarningCircle,
} from '../icons';
import { useState, type ReactNode } from 'react';
import { AreaChart } from '../components/AreaChart';
import { Avatar } from '../components/Avatar';
import { BottomTabBar } from '../components/BottomTabBar';
import { Logo, Wordmark } from '../components/Brand';
import { Button, IconButton } from '../components/Button';
import { CalloutLayer } from '../components/Callout';
import { Card } from '../components/Card';
import { ChatBubble, QuickReplyChips } from '../components/Chat';
import { Checkbox } from '../components/Checkbox';
import { EstimatedBadge, SimulationWatermark } from '../components/Clinical';
import { CopilotBar } from '../components/CopilotBar';
import { DataTable, type DataTableColumn } from '../components/DataTable';
import { DatePicker } from '../components/DatePicker';
import { DropdownMenu } from '../components/DropdownMenu';
import { Field, Textarea, TextInput } from '../components/Field';
import { MoneyInput } from '../components/MoneyInput';
import { NumberInput } from '../components/NumberInput';
import { PasswordInput } from '../components/PasswordInput';
import { GlassPanel } from '../components/GlassPanel';
import { Icon } from '../components/Icon';
import { LayerRow } from '../components/LayerRow';
import { KpiTile, MetricRow, ProgressBar, SpendBar, Sparkline } from '../components/Metrics';
import { Modal, Sheet } from '../components/Overlay';
import { Pill } from '../components/Pill';
import { RadioCardGroup } from '../components/RadioCard';
import { SearchField } from '../components/SearchField';
import { SegmentedControl } from '../components/SegmentedControl';
import { Select } from '../components/Select';
import { Slider } from '../components/Slider';
import { ComingSoon, EmptyState, Skeleton, SkeletonText, Spinner } from '../components/States';
import { AppShell, SideNav, SideNavItem, SideNavSection, TopBar } from '../components/AppShell';
import { PillTabs, PillTabsPanel } from '../components/Tabs';
import { Timeline } from '../components/Timeline';
import { useToast } from '../components/Toast';
import { Toggle, ToggleGrid, ToggleRow } from '../components/Toggle';
import { Tooltip } from '../components/Tooltip';
import { Divider, Emph, Eyebrow, Figure, Kbd, Title } from '../components/Typography';
import type { UiLocale } from '../i18n';
import { formatMoney } from '../lib/format';
import { uiCatalogs } from '../i18n/catalogs';
import { resolveUiLocale } from '../i18n/format';
import { NacreProvider } from '../provider/NacreProvider';
import { Theme } from '../provider/Theme';
import {
  anatomyPalette,
  clinicPalette,
  clinicalPalette,
  pearlGradient,
  semanticPalette,
  theatrePalette,
  type ThemeName,
} from '../tokens';

const SECTIONS = [
  ['tokens', 'Tokens'],
  ['type', 'Typography'],
  ['buttons', 'Buttons'],
  ['pills', 'Pills'],
  ['cards', 'Cards & KPI'],
  ['tabs', 'Tabs & segmented'],
  ['forms', 'Form fields'],
  ['toggles', 'Toggles & choices'],
  ['pickers', 'Select & date'],
  ['table', 'Data table'],
  ['metrics', 'Metrics & charts'],
  ['timeline', 'Timeline'],
  ['studio', '3D & AR'],
  ['chat', 'Chat'],
  ['phone', 'Phone'],
  ['states', 'States'],
  ['overlays', 'Overlays & feedback'],
  ['misc', 'Menus, avatars, misc'],
  ['brand', 'Brand'],
  ['nav', 'Navigation'],
] as const;

type SectionKey = (typeof SECTIONS)[number][0];

function Section({
  theme,
  id,
  title,
  children,
}: {
  theme: ThemeName;
  id: SectionKey;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="af-gallery__section" id={`${theme}-${id}`} aria-labelledby={`${theme}-${id}-h`}>
      <h3 id={`${theme}-${id}-h`}>{title}</h3>
      {children}
    </section>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <p className="af-gallery__label">{children}</p>;
}

function Swatch({ name, value }: { name: string; value: string }) {
  return (
    <div className="af-gallery__swatch">
      <div className="af-gallery__swatch-chip" style={{ background: value }} />
      <div className="af-gallery__swatch-text">
        <strong>{name}</strong>
        <span className="af-num">{value.startsWith('linear') ? 'gradient 118°' : value}</span>
      </div>
    </div>
  );
}

interface DemoRow {
  id: string;
  name: string;
  origin: string;
  clicks: number;
  sales: number;
  commission: number;
}

const DEMO_ROWS: DemoRow[] = [
  { id: 'a1', name: 'Ana Lopes', origin: 'curso de HOF', clicks: 4120, sales: 61, commission: 609000 },
  {
    id: 'a2',
    name: 'Rafa Martins',
    origin: 'criadora de conteúdo',
    clicks: 9870,
    sales: 44,
    commission: 439000,
  },
  {
    id: 'a3',
    name: 'Dr. João Costa',
    origin: 'cirurgião-dentista',
    clicks: 1210,
    sales: 28,
    commission: 279000,
  },
  { id: 'a4', name: 'Bia Santos', origin: 'biomédica', clicks: 980, sales: 19, commission: 189000 },
  { id: 'a5', name: 'Carla Nunes', origin: 'indicação', clicks: 640, sales: 12, commission: 119000 },
  { id: 'a6', name: 'Diego Alves', origin: 'evento', clicks: 410, sales: 7, commission: 69000 },
];

const MRR = [
  ['dez', 118],
  ['jan', 124],
  ['fev', 129],
  ['mar', 133],
  ['abr', 141],
  ['mai', 148],
  ['jun', 156],
  ['jul', 163],
  ['ago', 172],
  ['set', 184],
  ['out', 197],
  ['nov', 214.6],
] as const;

function ThemeGallery({ theme }: { theme: ThemeName }) {
  const toast = useToast();
  const [tab, setTab] = useState('resumo');
  const [billing, setBilling] = useState<'mensal' | 'anual' | 'datas'>('mensal');
  const [name, setName] = useState('Helena Duarte');
  const [notes, setNotes] = useState('');
  const [units, setUnits] = useState<number | null>(15);
  const [price, setPrice] = useState<number | null>(49900);
  const [consent, setConsent] = useState(true);
  const [whatsapp, setWhatsapp] = useState('platform');
  const [modules, setModules] = useState<Record<string, boolean>>({
    anatomy: true,
    ar: true,
    faceAi: true,
    marketing: false,
  });
  const [plan, setPlan] = useState<string>('pro');
  const [date, setDate] = useState<string | null>('2026-12-10');
  const [rows, setRows] = useState<DemoRow[]>(DEMO_ROWS.slice(0, 3));
  const [loadingMore, setLoadingMore] = useState(false);
  const [layers, setLayers] = useState({ skin: 60, muscle: 100, artery: 100 });
  const [visible, setVisible] = useState({ skin: true, muscle: true, artery: true });
  const [reply, setReply] = useState<string | undefined>('leve');
  const [phoneTab, setPhoneTab] = useState('home');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [slider, setSlider] = useState(40);
  const [toggle, setToggle] = useState(true);

  const columns: DataTableColumn<DemoRow>[] = [
    { key: 'name', header: 'Afiliado', cell: (r) => r.name },
    { key: 'origin', header: 'Origem', hideOnMobile: true },
    { key: 'clicks', header: 'Cliques', numeric: true, cell: (r) => r.clicks.toLocaleString('pt-BR') },
    { key: 'sales', header: 'Vendas', numeric: true },
    { key: 'commission', header: 'Comissão', numeric: true, cell: (r) => formatMoney(r.commission) },
  ];

  const loadMore = () => {
    setLoadingMore(true);
    window.setTimeout(() => {
      setRows((current) => DEMO_ROWS.slice(0, Math.min(DEMO_ROWS.length, current.length + 3)));
      setLoadingMore(false);
    }, 600);
  };

  return (
    <>
      <Section theme={theme} id="tokens" title="Tokens">
        <Label>{theme === 'clinic' ? 'Clinic palette' : 'Theatre palette'}</Label>
        <div className="af-gallery__swatches">
          {Object.entries(theme === 'clinic' ? clinicPalette : theatrePalette).map(([k, v]) => (
            <Swatch key={k} name={k} value={v} />
          ))}
        </div>
        <Label>Pearl, semantic, clinical</Label>
        <div className="af-gallery__swatches">
          <Swatch name="pearl soft" value={pearlGradient.soft} />
          <Swatch name="pearl strong" value={pearlGradient.strong} />
          {Object.entries(semanticPalette).map(([k, v]) => (
            <Swatch key={k} name={k} value={v.color} />
          ))}
          {Object.entries(clinicalPalette).map(([k, v]) => (
            <Swatch key={k} name={k} value={v.color} />
          ))}
        </div>
        <Label>Anatomy legend</Label>
        <div className="af-gallery__swatches">
          {Object.entries(anatomyPalette).map(([k, v]) => (
            <Swatch key={k} name={k} value={v} />
          ))}
        </div>
      </Section>

      <Section theme={theme} id="type" title="Typography">
        <Title level={4} size="xl">
          O rosto, em <Emph>todas</Emph> as camadas.
        </Title>
        <Title level={4} size="lg">
          Bom dia, <Emph>Dra. Marina</Emph>
        </Title>
        <Title level={4} size="md">
          Planos e <Emph>preços</Emph>
        </Title>
        <p>Interface text in Inter with cv11 and ss01 — Toxina 15 U · Ácido hialurônico 1,2 ml.</p>
        <div className="af-gallery__row">
          <Eyebrow icon={<Icon icon={CalendarBlank} size={14} />}>Agenda de hoje</Eyebrow>
          <Figure size="lg">R$ 7.840</Figure>
          <Figure size="md">1,9%</Figure>
          <Kbd>⌘K</Kbd>
        </div>
      </Section>

      <Section theme={theme} id="buttons" title="Buttons">
        <div className="af-gallery__row">
          <Button leadingIcon={<Icon icon={Plus} />}>Nova sessão</Button>
          <Button variant="ghost" leadingIcon={<Icon icon={ChatCircle} />}>
            Mensagem
          </Button>
          <Button variant="nacre" leadingIcon={<Icon icon={Sparkle} />}>
            Apresentar à paciente
          </Button>
          <Button variant="danger" leadingIcon={<Icon icon={FirstAidKit} />}>
            Assistência de emergência
          </Button>
          <Button variant="quiet">Cancelar</Button>
        </div>
        <Label>Small, loading, disabled, link</Label>
        <div className="af-gallery__row">
          <Button size="sm">Salvar</Button>
          <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Copy} size={16} />}>
            Duplicar
          </Button>
          <Button loading>Salvando</Button>
          <Button variant="ghost" disabled>
            Indisponível
          </Button>
          <Button variant="ghost" href="#clinic-buttons">
            Link button
          </Button>
          <IconButton aria-label="Notificações" icon={<Icon icon={Bell} />} badge />
          <IconButton aria-label="Mais ações" icon={<Icon icon={DotsThree} />} variant="plain" size="sm" />
          <IconButton aria-label="Adicionar" icon={<Icon icon={Plus} />} variant="primary" />
        </div>
      </Section>

      <Section theme={theme} id="pills" title="Pills">
        <div className="af-gallery__row">
          <Pill tone="ok">confirmado</Pill>
          <Pill tone="warn">termo pendente</Pill>
          <Pill tone="err">Sem resposta há 6 h</Pill>
          <Pill tone="toxin">glabela</Pill>
          <Pill tone="filler">lábios</Pill>
          <Pill tone="ink">Founder</Pill>
          <Pill tone="line">LGPD · consentimento</Pill>
          <Pill tone="neutral">rascunho</Pill>
          <Pill tone="ok" dot size="sm">
            ativo
          </Pill>
        </div>
      </Section>

      <Section theme={theme} id="cards" title="Cards & KPI">
        <div className="af-gallery__grid">
          <Card eyebrow="Alertas" icon={<Icon icon={Warning} size={14} />} count={4}>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
              <li>2 lotes vencem em 30 dias</li>
              <li>1 termo sem assinatura · Bianca</li>
            </ul>
          </Card>
          <KpiTile
            label="Faturamento previsto"
            icon={<Icon icon={ChartLineUp} size={14} />}
            value="R$ 7.840"
            caption="+18% vs. média de domingo · margem 64%"
            sparkline={[3, 4, 3.6, 5, 4.8, 6, 5.6, 7.2, 7.8]}
            sparklineLabel="Tendência em alta"
          />
          <KpiTile label="Receita mensal" value="R$ 214,6 mil" caption="+11% no mês" captionTone="ok" />
          <KpiTile label="Cancelamento" value="1,9%" unit="mensal" />
          <Card
            eyebrow="Beauty Plans · estoque"
            title="R$ 18,2 mil"
            actions={
              <Button size="sm" variant="ghost">
                Ver
              </Button>
            }
            variant="raised"
          >
            <p style={{ margin: 0, fontSize: 12 }}>4 planos enviados · 62% aprovam</p>
          </Card>
        </div>
      </Section>

      <Section theme={theme} id="tabs" title="Tabs & segmented">
        <PillTabs
          aria-label="Prontuário"
          value={tab}
          onValueChange={setTab}
          items={[
            { value: 'resumo', label: 'Resumo' },
            { value: 'anamnese', label: 'Anamnese' },
            { value: 'sessoes', label: 'Sessões', count: 3 },
            { value: 'fotos', label: 'Fotos e 3D' },
            { value: 'passaporte', label: 'Passaporte', disabled: true },
          ]}
        >
          <PillTabsPanel value="resumo">Resumo panel</PillTabsPanel>
          <PillTabsPanel value="anamnese">Anamnese panel</PillTabsPanel>
          <PillTabsPanel value="sessoes">Sessões panel</PillTabsPanel>
          <PillTabsPanel value="fotos">Fotos panel</PillTabsPanel>
        </PillTabs>
        <Label>Segmented</Label>
        <div className="af-gallery__row">
          <SegmentedControl
            aria-label="Cobrança"
            value={billing}
            onValueChange={setBilling}
            options={[
              { value: 'mensal', label: 'Mensal' },
              { value: 'anual', label: 'Anual' },
              { value: 'datas', label: 'Por datas' },
            ]}
          />
          <SegmentedControl
            aria-label="Vista"
            size="sm"
            defaultValue="3d"
            options={[
              { value: 'fotos', label: 'Fotos' },
              { value: '3d', label: '3D' },
              { value: 'lado', label: 'Lado a lado' },
            ]}
          />
        </div>
      </Section>

      <Section theme={theme} id="forms" title="Form fields">
        <div className="af-gallery__grid">
          <Field label="Nome" hint="Como aparece no prontuário" required>
            <TextInput value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="E-mail" error="Informe um e-mail válido">
            <TextInput type="email" defaultValue="helena@" />
          </Field>
          <Field label="Senha">
            <PasswordInput defaultValue="" />
          </Field>
          <Field label="Mensal" hint="Valor em centavos internamente">
            <MoneyInput value={price} onValueChange={setPrice} />
          </Field>
          <Field label="Toxina">
            <NumberInput value={units} onValueChange={setUnits} min={0} max={200} unit="U" />
          </Field>
          <Field label="Desativado" disabled>
            <TextInput defaultValue="somente leitura" />
          </Field>
          <Field label="Observações" optional>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Anotações da sessão"
            />
          </Field>
        </div>
      </Section>

      <Section theme={theme} id="toggles" title="Toggles & choices">
        <div className="af-gallery__row">
          <Toggle aria-label="Ativar" checked={toggle} onCheckedChange={setToggle} />
          <Toggle aria-label="Ativar pequeno" size="sm" defaultChecked />
          <Toggle aria-label="Desativado" disabled />
          <Checkbox label="Consentimento de imagem" checked={consent} onCheckedChange={setConsent} />
          <Checkbox label="Parcial" checked="indeterminate" />
          <Checkbox label="Desativado" disabled description="Requer permissão" />
        </div>
        <Label>Modules grid</Label>
        <ToggleGrid>
          <ToggleRow
            label="Anatomia 3D"
            checked={modules.anatomy}
            onCheckedChange={(v) => setModules((m) => ({ ...m, anatomy: v }))}
          />
          <ToggleRow
            label="AR ao vivo"
            checked={modules.ar}
            onCheckedChange={(v) => setModules((m) => ({ ...m, ar: v }))}
          />
          <ToggleRow
            label="Face AI"
            checked={modules.faceAi}
            onCheckedChange={(v) => setModules((m) => ({ ...m, faceAi: v }))}
          />
          <ToggleRow
            label="Marketing AI"
            checked={modules.marketing}
            onCheckedChange={(v) => setModules((m) => ({ ...m, marketing: v }))}
            aside={<ComingSoon />}
          />
        </ToggleGrid>
        <Label>Radio cards</Label>
        <Field label="WhatsApp">
          <RadioCardGroup
            value={whatsapp}
            onValueChange={setWhatsapp}
            options={[
              {
                value: 'platform',
                title: 'Incluído pela plataforma',
                description: '2.000 mensagens/mês no plano · acima disso R$ 0,06 por mensagem',
              },
              {
                value: 'own',
                title: 'Clínica conecta o próprio número',
                description: 'a clínica paga à Meta diretamente',
              },
            ]}
          />
        </Field>
      </Section>

      <Section theme={theme} id="pickers" title="Select & date">
        <div className="af-gallery__grid">
          <Field label="Plano">
            <Select
              value={plan}
              onValueChange={setPlan}
              options={[
                { value: 'solo', label: 'Solo', description: '1 profissional' },
                { value: 'pro', label: 'Pro 3D', description: 'até 3 profissionais' },
                { value: 'clinica', label: 'Clínica', description: 'até 10 profissionais' },
                { value: 'estudante', label: 'Estudante', disabled: true },
              ]}
            />
          </Field>
          <Field label="Sem valor">
            <Select options={[{ value: 'a', label: 'Opção A' }]} />
          </Field>
          <Field label="Reavaliação" hint="Dia ou digite dd/mm/aaaa">
            <DatePicker value={date} onValueChange={setDate} min="2026-01-01" />
          </Field>
        </div>
      </Section>

      <Section theme={theme} id="table" title="Data table">
        <Card padding="sm">
          <DataTable
            caption="Afiliados"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            hasMore={rows.length < DEMO_ROWS.length}
            nextCursor={rows.length < DEMO_ROWS.length ? `c${rows.length}` : null}
            onLoadMore={loadMore}
            loadingMore={loadingMore}
            onRowClick={(r) => toast.info(r.name)}
          />
        </Card>
        <div className="af-gallery__grid" style={{ marginTop: 14 }}>
          <Card padding="sm" eyebrow="Loading">
            <DataTable
              caption="Carregando"
              columns={columns.slice(0, 3)}
              rows={[]}
              rowKey={(r) => r.id}
              loading
              skeletonRows={3}
            />
          </Card>
          <Card padding="sm" eyebrow="Empty">
            <DataTable caption="Vazio" columns={columns.slice(0, 3)} rows={[]} rowKey={(r) => r.id} />
          </Card>
        </div>
      </Section>

      <Section theme={theme} id="metrics" title="Metrics & charts">
        <div className="af-gallery__grid">
          <Card eyebrow="Proporções" actions={<Pill tone="ok">simetria 94%</Pill>}>
            <MetricRow label="Terço superior" value="32%" ratio={0.32} />
            <MetricRow label="Terço médio" value="29%" ratio={0.29} />
            <MetricRow
              label="Terço inferior"
              value="39%"
              ratio={0.39}
              tone="warn"
              note="+6%"
              noteTone="warn"
            />
            <MetricRow label="Ângulo nasolabial" value="104°" note="perfil 3D" />
          </Card>
          <Card eyebrow="Gastos de IA e mensagens">
            <div style={{ display: 'grid', gap: 12 }}>
              <SpendBar label="Hoje" used={310} limit={500} format={(c) => formatMoney(c, 'USD')} />
              <SpendBar label="Mês" used={4100} limit={5000} format={(c) => formatMoney(c, 'USD')} />
              <SpendBar label="Limite" used={5200} limit={5000} format={(c) => formatMoney(c, 'USD')} />
              <ProgressBar value={62} aria-label="Progresso" />
            </div>
          </Card>
          <Card eyebrow="Sparkline">
            <Sparkline data={[2, 3, 2.5, 4, 3.5, 5, 6]} tone="pearl" />
          </Card>
        </div>
        <Card eyebrow="Receita recorrente · 12 meses" style={{ marginTop: 14 }}>
          <AreaChart
            title="Receita recorrente · 12 meses"
            unit="R$ mil"
            data={MRR.map(([label, value]) => ({ label, value }))}
            formatValue={(v) => `R$ ${v.toLocaleString('pt-BR')} mil`}
          />
        </Card>
      </Section>

      <Section theme={theme} id="timeline" title="Timeline">
        <div className="af-gallery__grid">
          <Card eyebrow="Agenda de hoje" icon={<Icon icon={CalendarBlank} size={14} />} count={6}>
            <Timeline
              aria-label="Agenda de hoje"
              items={[
                {
                  id: '1',
                  time: '09:00',
                  title: 'Helena Duarte',
                  subtitle: 'Toxina · retorno 14 dias · Sala 1',
                  status: (
                    <Pill tone="ok" size="sm">
                      confirmado
                    </Pill>
                  ),
                  state: 'done',
                  href: '#',
                },
                {
                  id: '2',
                  time: '10:30',
                  title: 'Camila Rocha',
                  subtitle: 'Preenchimento labial · AH 1 ml',
                  status: (
                    <Pill tone="toxin" size="sm">
                      plano aprovado
                    </Pill>
                  ),
                  state: 'current',
                  onClick: () => toast.info('Camila Rocha'),
                },
                {
                  id: '3',
                  time: '11:30',
                  title: 'Bianca Moura',
                  subtitle: 'Avaliação 3D · primeira consulta',
                  status: (
                    <Pill tone="warn" size="sm">
                      termo pendente
                    </Pill>
                  ),
                },
                {
                  id: '4',
                  time: '14:00',
                  title: 'Renata Lins',
                  subtitle: 'Bioestimulador · sessão 2 de 3',
                  status: (
                    <Pill tone="err" size="sm">
                      sem resposta
                    </Pill>
                  ),
                  state: 'alert',
                },
              ]}
            />
          </Card>
        </div>
      </Section>

      <Section theme={theme} id="studio" title="3D & AR">
        <div className="af-gallery__grid">
          <GlassPanel eyebrow="Camadas" actions={<span className="af-eyebrow">opacidade</span>}>
            <LayerRow
              label="Pele"
              color={anatomyPalette.bone}
              opacity={layers.skin}
              onOpacityChange={(v) => setLayers((l) => ({ ...l, skin: v }))}
              visible={visible.skin}
              onVisibleChange={(v) => setVisible((s) => ({ ...s, skin: v }))}
            />
            <LayerRow
              label="Músculos"
              color={anatomyPalette.muscle}
              opacity={layers.muscle}
              onOpacityChange={(v) => setLayers((l) => ({ ...l, muscle: v }))}
              visible={visible.muscle}
              onVisibleChange={(v) => setVisible((s) => ({ ...s, muscle: v }))}
            />
            <LayerRow
              label="Artérias"
              color={anatomyPalette.artery}
              opacity={layers.artery}
              onOpacityChange={(v) => setLayers((l) => ({ ...l, artery: v }))}
              visible={visible.artery}
              onVisibleChange={(v) => setVisible((s) => ({ ...s, artery: v }))}
            />
            <LayerRow
              label="Zonas de risco"
              color={anatomyPalette.artery}
              icon={<Icon icon={WarningCircle} size={12} />}
              visible={false}
              onVisibleChange={() => undefined}
            />
          </GlassPanel>
          <GlassPanel eyebrow="Músculos ativos agora">
            <MetricRow label="Corrugador" value="72%" ratio={0.72} tone="pearl" />
            <MetricRow label="Prócero" value="64%" ratio={0.64} tone="pearl" />
            <div style={{ marginTop: 10 }}>
              <EstimatedBadge />
            </div>
          </GlassPanel>
          <SimulationWatermark>
            <div
              style={{ height: 180, background: pearlGradient.soft }}
              role="img"
              aria-label="Proposta B · Equilíbrio"
            />
          </SimulationWatermark>
          <SimulationWatermark placement="tiled">
            <div
              style={{ height: 180, background: 'linear-gradient(160deg,#c49a8a,#7a5a52)' }}
              role="img"
              aria-label="Simulação de lábios"
            />
          </SimulationWatermark>
        </div>
        <div className="af-gallery__stage" style={{ marginTop: 14 }} data-theme="theatre">
          <CalloutLayer
            callouts={[
              {
                id: 't3',
                anchor: { x: 46, y: 22 },
                label: { x: 18, y: 18 },
                title: 'T3 · Frontal E',
                detail: 'toxina · 2 U',
                color: anatomyPalette.smas,
              },
              {
                id: 'art',
                anchor: { x: 58, y: 30 },
                label: { x: 80, y: 24 },
                title: 'A. temporal superficial',
                detail: 'zona de risco · têmpora',
                color: anatomyPalette.artery,
                onSelect: () => toast.info('A. temporal superficial'),
              },
              {
                id: 'f1',
                anchor: { x: 50, y: 70 },
                label: { x: 20, y: 74 },
                title: 'F1 · Lábio superior',
                detail: 'AH · 0,4 ml',
                color: clinicalPalette.filler.color,
              },
              {
                id: 'n',
                anchor: { x: 60, y: 55 },
                label: { x: 82, y: 60 },
                title: 'Ramos do n. facial',
                detail: 'temporal e zigomático',
                color: anatomyPalette.nerve,
              },
            ]}
            activeId="art"
          >
            <div style={{ height: 300 }} />
          </CalloutLayer>
        </div>
      </Section>

      <Section theme={theme} id="chat" title="Chat">
        <Card>
          <ChatBubble direction="ai" agent="Care AI">
            Bom dia, Helena! Como está a região dos lábios hoje?
          </ChatBubble>
          <QuickReplyChips
            selected={reply}
            onSelect={setReply}
            options={[
              { value: 'bem', label: 'Tudo bem' },
              { value: 'leve', label: 'Inchaço leve' },
              { value: 'dor', label: 'Dor ou mudança de cor' },
            ]}
          />
          <ChatBubble direction="out" time="09:14" status="read">
            Inchaço leve
          </ChatBubble>
          <ChatBubble direction="in" time="09:15">
            Posso remarcar para sexta?
          </ChatBubble>
        </Card>
      </Section>

      <Section theme={theme} id="phone" title="Phone">
        <div className="af-gallery__phone">
          <div style={{ padding: 16, minHeight: 120 }}>
            <Title level={4} size="md">
              Olá, <Emph>Helena</Emph>
            </Title>
          </div>
          <BottomTabBar
            aria-label={`Navegação do paciente (${theme})`}
            value={phoneTab}
            onValueChange={setPhoneTab}
            items={[
              { value: 'home', label: 'Início', icon: <Icon icon={House} size={22} /> },
              { value: 'plan', label: 'Meu plano', icon: <Icon icon={Sparkle} size={22} /> },
              { value: 'passport', label: 'Passaporte', icon: <Icon icon={Stack} size={22} /> },
              {
                value: 'messages',
                label: 'Mensagens',
                icon: <Icon icon={ChatCircle} size={22} />,
                badge: 2,
                badgeLabel: '2 novas',
              },
            ]}
          />
        </div>
      </Section>

      <Section theme={theme} id="states" title="States">
        <div className="af-gallery__grid">
          <EmptyState
            icon={<Icon icon={Package} />}
            title="Nenhum lote registrado"
            description="Registre o primeiro lote para controlar validade."
            action={
              <Button size="sm" variant="ghost">
                Registrar lote
              </Button>
            }
          />
          <EmptyState />
          <div style={{ display: 'grid', gap: 10 }}>
            <Skeleton height={36} radius="md" />
            <SkeletonText lines={3} />
          </div>
          <div style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
            <ComingSoon />
            <ComingSoon variant="inline" />
            <ComingSoon variant="card" description="Integração com laboratórios parceiros." />
            <Spinner />
          </div>
        </div>
      </Section>

      <Section theme={theme} id="overlays" title="Overlays & feedback">
        <div className="af-gallery__row">
          <Button variant="ghost" onClick={() => setSheetOpen(true)}>
            Abrir painel
          </Button>
          <Button variant="ghost" onClick={() => setModalOpen(true)}>
            Abrir modal
          </Button>
          <Button variant="ghost" onClick={() => toast.success()}>
            Toast de sucesso
          </Button>
          <Button variant="ghost" onClick={() => toast.error()}>
            Toast de erro
          </Button>
          <Tooltip content="Excluir move para a lixeira — sempre recuperável">
            <Button variant="ghost" leadingIcon={<Icon icon={Trash} />}>
              Tooltip
            </Button>
          </Tooltip>
        </div>
        <Sheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          eyebrow="Paciente"
          title="Helena Duarte"
          description="34 anos · paciente desde mar 2026"
          footer={
            <>
              <Button variant="ghost" onClick={() => setSheetOpen(false)}>
                Cancelar
              </Button>
              <Button
                onClick={() => {
                  setSheetOpen(false);
                  toast.success();
                }}
              >
                Salvar
              </Button>
            </>
          }
        >
          <Field label="Nome">
            <TextInput defaultValue="Helena Duarte" />
          </Field>
        </Sheet>
        <Modal
          open={modalOpen}
          onOpenChange={setModalOpen}
          title="Excluir plano?"
          description="O plano vai para a lixeira e pode ser restaurado."
          size="sm"
          role="alertdialog"
          footer={
            <>
              <Button variant="ghost" onClick={() => setModalOpen(false)}>
                Cancelar
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setModalOpen(false);
                  toast.success();
                }}
              >
                Excluir
              </Button>
            </>
          }
        />
      </Section>

      <Section theme={theme} id="misc" title="Menus, avatars, misc">
        <div className="af-gallery__row">
          <DropdownMenu
            trigger={<IconButton aria-label="Ações do plano" icon={<Icon icon={DotsThree} />} />}
            items={[
              {
                key: 'edit',
                label: 'Editar',
                icon: <Icon icon={PencilSimple} size={16} />,
                onSelect: () => toast.info('Editar'),
              },
              { key: 'dup', label: 'Duplicar', icon: <Icon icon={Copy} size={16} />, shortcut: '⌘D' },
              { type: 'separator', key: 's' },
              { key: 'del', label: 'Excluir', icon: <Icon icon={Trash} size={16} />, tone: 'danger' },
            ]}
          />
          <Avatar name="Helena Duarte" />
          <Avatar name="Lucas Ferreira" size="lg" />
          <Avatar name="Mariana Couto" size="sm" ring />
          <Avatar name="Clínica Bella Face" decorative={false} />
          <SearchField value={search} onValueChange={setSearch} placeholder="Paciente, lote, procedimento" />
          <div style={{ width: 200 }}>
            <Slider
              aria-label="Intensidade"
              value={slider}
              onValueChange={setSlider}
              tone="pearl"
              valueText={(v) => `${v}%`}
            />
          </div>
        </div>
        <Divider />
        <Divider label="ou" />
      </Section>

      <Section theme={theme} id="brand" title="Brand">
        <div className="af-gallery__row">
          <Logo size={48} />
          <Logo size={48} decorative={false} />
          <Wordmark
            withLogo
            size="lg"
            tagline="Anatomia, inteligência e cuidado — em todas as camadas do rosto."
          />
          <Wordmark size="md" />
        </div>
      </Section>

      <Section theme={theme} id="nav" title="Navigation">
        <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'minmax(220px, 260px) minmax(0, 1fr)' }}>
          <div
            style={{
              border: '1px solid var(--af-border)',
              borderRadius: 14,
              background: 'var(--af-sidebar-bg)',
            }}
          >
            <SideNav
              aria-label={`Exemplo de navegação (${theme})`}
              header={
                <>
                  <Wordmark withLogo size="sm" />
                  {theme === 'theatre' && <Eyebrow>Founder</Eyebrow>}
                </>
              }
              footer={
                <ul>
                  <SideNavItem icon={<Icon icon={Lifebuoy} />} label="Ajuda" href="#" />
                  <SideNavItem icon={<Icon icon={Gear} />} label="Ajustes" href="#" />
                </ul>
              }
            >
              <SideNavSection>
                <SideNavItem icon={<Icon icon={House} />} label="Início" href="#" active />
                <SideNavItem
                  icon={<Icon icon={Users} />}
                  label="Pacientes"
                  href="#"
                  aside={<span className="af-count">12</span>}
                />
                <SideNavItem icon={<Icon icon={Cube} />} label="Estúdio 3D" href="#" />
              </SideNavSection>
              <SideNavSection title="Crescimento">
                <SideNavItem icon={<Icon icon={CurrencyCircleDollar} />} label="Financeiro" href="#" />
                <SideNavItem
                  icon={<Icon icon={Question} />}
                  label="Marketing AI"
                  href="#"
                  aside={<ComingSoon />}
                />
              </SideNavSection>
            </SideNav>
          </div>
          <div>
            <TopBar
              level={2}
              title={
                <>
                  Bom dia, <Emph>Dra. Marina</Emph>
                </>
              }
              subtitle="Domingo, 29 nov · 6 atendimentos · Clínica Aurora"
              search={
                <SearchField
                  value=""
                  onValueChange={() => undefined}
                  size="sm"
                  placeholder="Paciente, lote, procedimento"
                />
              }
              actions={<IconButton aria-label="Notificações" icon={<Icon icon={Bell} />} badge />}
            >
              <CopilotBar
                shortcut={false}
                onOpen={() => toast.info('Copilot')}
                onVoice={() => toast.info('Voz')}
                examples="— “quanto lucrei este mês?”, “tenho estoque para amanhã?”"
              />
            </TopBar>
          </div>
        </div>
      </Section>
    </>
  );
}

function ShellDemo() {
  return (
    <div className="af-gallery__shell">
      <AppShell
        mainId="af-gallery-shell-main"
        sidebar={
          <SideNav aria-label="Exemplo de app" header={<Wordmark withLogo size="sm" />}>
            <SideNavSection>
              <SideNavItem icon={<Icon icon={House} />} label="Início" active onClick={() => undefined} />
              <SideNavItem icon={<Icon icon={CalendarBlank} />} label="Agenda" onClick={() => undefined} />
            </SideNavSection>
          </SideNav>
        }
      >
        <TopBar level={2} title="App shell" subtitle="Sidebar + main; drawer on narrow screens" />
        <Card eyebrow="Conteúdo">Main area</Card>
      </AppShell>
    </div>
  );
}

export interface GalleryProps {
  /** Starting locale of the component strings. */
  locale?: UiLocale;
}

/** Every Nacre component with its variants and states, in the clinic and theatre themes. */
export function Gallery({ locale: initialLocale = 'pt-BR' }: GalleryProps) {
  const [locale, setLocale] = useState<UiLocale>(initialLocale);
  return (
    <NacreProvider locale={locale} catalog={uiCatalogs[resolveUiLocale(locale)]}>
      <div className="af-gallery af-theme-surface" data-theme="clinic">
        <nav className="af-gallery__toc" aria-label="Gallery sections">
          <Wordmark withLogo size="sm" />
          <p className="af-gallery__label">Nacre gallery · dev only</p>
          <SegmentedControl
            aria-label="Locale"
            size="sm"
            value={locale}
            onValueChange={setLocale}
            options={[
              { value: 'pt-BR', label: 'pt-BR' },
              { value: 'en', label: 'en' },
              { value: 'es', label: 'es' },
            ]}
          />
          {(['clinic', 'theatre'] as const).map((theme) => (
            <div key={theme}>
              <p className="af-gallery__label">{theme}</p>
              <ul>
                {SECTIONS.map(([id, label]) => (
                  <li key={id}>
                    <a href={`#${theme}-${id}`}>{label}</a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <p className="af-gallery__label">
            <a href="#gallery-shell">App shell</a>
          </p>
        </nav>
        <div className="af-gallery__content">
          {(['clinic', 'theatre'] as const).map((theme) => (
            <Theme key={theme} theme={theme} className="af-gallery__theme">
              <Title level={2} size="lg">
                {theme === 'clinic' ? (
                  <>
                    Clinic · <Emph>light</Emph>
                  </>
                ) : (
                  <>
                    Theatre · <Emph>dark</Emph>
                  </>
                )}
              </Title>
              <ThemeGallery theme={theme} />
            </Theme>
          ))}
          <Theme theme="clinic" className="af-gallery__theme">
            <section id="gallery-shell" aria-labelledby="gallery-shell-h">
              <Title level={2} size="lg" id="gallery-shell-h">
                App <Emph>shell</Emph>
              </Title>
              <ShellDemo />
            </section>
          </Theme>
        </div>
      </div>
    </NacreProvider>
  );
}

export default Gallery;
