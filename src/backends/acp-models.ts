import { z } from 'zod';

const Id = z.string().min(1).max(500);
const Label = z.string().trim().min(1).max(500);

const Choice = z.object({
  value: Id,
  name: Label,
  description: z.string().max(2_000).nullish().catch(null),
});

const Group = z.object({ name: Label, options: z.array(Choice).max(500) });

const SelectOption = z.object({
  id: Id,
  name: Label.nullish(),
  category: z.string().nullish(),
  type: z.literal('select'),
  currentValue: Id,
  options: z.array(z.union([Choice, Group])).max(500),
});

const Config = z.object({ configOptions: z.array(z.unknown()).max(100) });

const ModesFallback = z.object({
  modes: z.object({
    currentModeId: Id,
    availableModes: z
      .array(
        z.object({
          id: Id,
          name: Label,
          description: z.string().max(2_000).nullish().catch(null),
        }),
      )
      .max(100),
  }),
});

export type AcpModelOptions = {
  configId: string;
  currentModelId: string;
  models: Array<{
    id: string;
    label: string;
    description: string | null;
    group: string;
  }>;
};

export type AcpConfigSelectOption = {
  configId: string;
  category: string | null;
  label: string;
  currentValue: string;
  currentLabel: string;
  options: Array<{
    id: string;
    label: string;
    description: string | null;
  }>;
};

export type AcpSessionConfigOptions = {
  model: AcpModelOptions | null;
  thoughtLevel: AcpConfigSelectOption | null;
  mode: AcpConfigSelectOption | null;
};

function parseFlatSelectOption(
  option: z.infer<typeof SelectOption>,
  fallbackLabel: string,
): AcpConfigSelectOption {
  const choices = new Map<string, AcpConfigSelectOption['options'][number]>();

  for (const entry of option.options) {
    const entries = 'options' in entry ? entry.options : [entry];

    for (const { value, name, description } of entries) {
      if (choices.size >= 100) {
        break;
      }

      if (!choices.has(value)) {
        choices.set(value, {
          id: value,
          label: name,
          description: description ?? null,
        });
      }
    }
  }

  const list = [...choices.values()];

  const currentLabel =
    list.find((entry) => entry.id === option.currentValue)?.label ??
    option.currentValue;

  return {
    configId: option.id,
    category: option.category ?? null,
    label: option.name ?? fallbackLabel,
    currentValue: option.currentValue,
    currentLabel,
    options: list,
  };
}

/** Undefined means no configuration snapshot was supplied. */
export function readAcpSessionConfigOptions(
  payload: unknown,
): AcpSessionConfigOptions | undefined {
  const config = Config.safeParse(payload);

  if (!config.success) {
    return undefined;
  }

  const options = config.data.configOptions.flatMap((option) => {
    const parsed = SelectOption.safeParse(option);

    return parsed.success ? [parsed.data] : [];
  });

  const modelOption =
    options.find(({ category }) => category === 'model') ??
    options.find(({ id, category }) => id === 'model' && category == null);

  let model: AcpModelOptions | null = null;

  if (modelOption) {
    const models = new Map<string, AcpModelOptions['models'][number]>();

    for (const entry of modelOption.options) {
      const choices = 'options' in entry ? entry.options : [entry];
      const group = 'options' in entry ? entry.name : 'Models';

      for (const { value, name, description } of choices) {
        if (models.size >= 500) {
          break;
        }

        if (!models.has(value)) {
          models.set(value, {
            id: value,
            label: name,
            description: description ?? null,
            group,
          });
        }
      }
    }

    model = {
      configId: modelOption.id,
      currentModelId: modelOption.currentValue,
      models: [...models.values()],
    };
  }

  const thoughtLevelOption =
    options.find(({ category }) => category === 'thought_level') ??
    options.find(
      ({ id, category }) => id === 'thought_level' && category == null,
    );

  const modeOption =
    options.find(({ category }) => category === 'mode') ??
    options.find(({ id, category }) => id === 'mode' && category == null);

  let mode: AcpConfigSelectOption | null = modeOption
    ? parseFlatSelectOption(modeOption, 'Mode')
    : null;

  if (!mode) {
    const fallback = ModesFallback.safeParse(payload);

    if (fallback.success) {
      const modeChoices = fallback.data.modes.availableModes.map((entry) => ({
        id: entry.id,
        label: entry.name,
        description: entry.description ?? null,
      }));

      const currentValue = fallback.data.modes.currentModeId;

      mode = {
        configId: 'mode',
        category: 'mode',
        label: 'Mode',
        currentValue,
        currentLabel:
          modeChoices.find((entry) => entry.id === currentValue)?.label ??
          currentValue,
        options: modeChoices,
      };
    }
  }

  return {
    model,
    thoughtLevel: thoughtLevelOption
      ? parseFlatSelectOption(thoughtLevelOption, 'Thinking')
      : null,
    mode,
  };
}

/** Undefined means no configuration snapshot was supplied; null means no model selector. */
export function readAcpModelOptions(
  payload: unknown,
): AcpModelOptions | null | undefined {
  const parsed = readAcpSessionConfigOptions(payload);

  return parsed === undefined ? undefined : parsed.model;
}
