import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';

export interface SelectOption { value: string; label: string; description?: string }

interface SelectFieldProps {
  id?: string;
  name?: string;
  label?: string;
  descriptionId?: string;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
}

export function SelectField({ id, name, label, descriptionId, value, onChange, options, placeholder, disabled, required, className }: SelectFieldProps) {
  return <Select.Root name={name} value={value} onValueChange={onChange} disabled={disabled} required={required}>
    <Select.Trigger id={id} aria-label={label} aria-describedby={descriptionId} className={['select-trigger', className].filter(Boolean).join(' ')}>
      <Select.Value placeholder={placeholder} />
      <Select.Icon asChild><ChevronDown size={16} aria-hidden="true" /></Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content position="popper" sideOffset={6} align="start" collisionPadding={12} className="select-menu">
        <Select.ScrollUpButton className="select-scroll"><ChevronUp size={15} /></Select.ScrollUpButton>
        <Select.Viewport className="select-options">
          {options.map((option) => <Select.Item key={option.value} value={option.value} textValue={option.label} className="select-option">
            <span className="select-option-copy">
              <Select.ItemText>{option.label}</Select.ItemText>
              {option.description && <small className="select-option-description">{option.description}</small>}
            </span>
            <Select.ItemIndicator asChild><Check size={16} /></Select.ItemIndicator>
          </Select.Item>)}
        </Select.Viewport>
        <Select.ScrollDownButton className="select-scroll"><ChevronDown size={15} /></Select.ScrollDownButton>
      </Select.Content>
    </Select.Portal>
  </Select.Root>;
}
