import React, { useState, useEffect, useRef } from 'react';
import { ChevronDown, Check, X } from 'lucide-react';
import { cn } from '../lib/utils';
import { createPortal } from 'react-dom';

interface Option {
  value: string;
  label: string;
}

interface SearchableSelectProps {
  options: (string | Option)[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  allowCustom?: boolean;
  explicitSelection?: boolean;
  commitOnSelection?: boolean;
  inputProps?: Pick<React.InputHTMLAttributes<HTMLInputElement>, "id" | "aria-required" | "aria-invalid" | "aria-describedby">;
}

export default function SearchableSelect({
  options,
  value,
  onChange,
  placeholder = 'Select option...',
  className,
  disabled,
  allowCustom = false,
  explicitSelection = false,
  commitOnSelection = false,
  inputProps
}: SearchableSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<React.CSSProperties>({});
  const menuId = React.useId();
  const edited = useRef(false);
  React.useLayoutEffect(() => {
    if (!isOpen || disabled) return;
    const place = () => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const height = window.visualViewport?.height ?? window.innerHeight;
      const below = height - rect.bottom - 12;
      const above = rect.top - 12;
      const openAbove = below < 200 && above > below;
      setPosition({
        left: explicitSelection ? Math.max(8, rect.left) : rect.left,
        width: explicitSelection ? Math.min(rect.width, window.innerWidth - Math.max(8, rect.left) - 8) : rect.width,
        ...(openAbove ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
        maxHeight: Math.max(40, Math.min(240, openAbove ? above : below)),
      });
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('resize', place);
    };
  }, [isOpen, disabled, explicitSelection]);
  const inputRef = useRef<HTMLInputElement>(null);

  // Normalize options array to standard Option[]
  const normalizedOptions: Option[] = React.useMemo(() => {
    return options.map(opt => {
      if (typeof opt === 'string') {
        return { value: opt, label: opt };
      }
      return opt;
    });
  }, [options]);

  // Find the label for the currently selected value
  const selectedLabel = React.useMemo(() => {
    const found = normalizedOptions.find(opt => opt.value === value);
    return found ? found.label : value;
  }, [normalizedOptions, value]);

  // Keep search in sync with standard input value when focused or closed
  useEffect(() => {
    if (!isOpen) {
      setSearch(selectedLabel || '');
    }
  }, [isOpen, selectedLabel]);

  const filteredOptions = React.useMemo(() => {
    const query = (search || '').toLowerCase().trim();
    if (!query) return normalizedOptions;
    if (explicitSelection) {
      const words = query.split(/\s+/);
      return normalizedOptions.filter(opt => words.every(word => opt.label.toLowerCase().includes(word)));
    }
    return normalizedOptions.filter(opt =>
      String(opt?.label || '').toLowerCase().includes(query) ||
      String(opt?.value || '').toLowerCase().includes(query)
    );
  }, [normalizedOptions, search, explicitSelection]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [search]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (containerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setIsOpen(false);
    };
    document.addEventListener('pointerdown', handleOutside);
    return () => document.removeEventListener('pointerdown', handleOutside);
  }, [isOpen]);

  useEffect(() => {
    if (explicitSelection && isOpen) {
      document.getElementById(`${menuId}-${highlightedIndex}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [explicitSelection, isOpen, highlightedIndex, menuId]);

  const handleSelect = (option: Option) => {
    edited.current = false;
    onChange(option.value);
    setSearch(option.label);
    setIsOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;

    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        if (explicitSelection) setSearch("");
        setIsOpen(true);
        e.preventDefault();
      }
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
        setHighlightedIndex(prev => 
          prev < filteredOptions.length - 1 ? prev + 1 : prev
        );
        e.preventDefault();
        break;
      case 'ArrowUp':
        setHighlightedIndex(prev => (prev > 0 ? prev - 1 : 0));
        e.preventDefault();
        break;
      case 'Enter':
        if (filteredOptions[highlightedIndex]) {
          handleSelect(filteredOptions[highlightedIndex]);
        } else if (search.trim()) {
          const exactMatch = normalizedOptions.find(opt => String(opt?.label || '').toLowerCase() === search.trim().toLowerCase());
          if (exactMatch) {
            handleSelect(exactMatch);
          } else if (allowCustom) {
            edited.current = false;
            onChange(search.trim());
            setIsOpen(false);
          }
        }
        e.preventDefault();
        break;
      case 'Escape':
        edited.current = false;
        setIsOpen(false);
        e.preventDefault();
        break;
      default:
        break;
    }
  };

  const hasExactMatch = React.useMemo(() => {
    const q = (search || '').trim().toLowerCase();
    if (!q) return true;
    return normalizedOptions.some(opt => String(opt?.label || '').toLowerCase() === q);
  }, [normalizedOptions, search]);

  return (
    <div ref={containerRef} className={cn("relative w-full", className)}>
      <div 
        onClick={() => {
          if (!disabled) {
            setIsOpen(true);
            if (explicitSelection && !isOpen) setSearch("");
            inputRef.current?.focus({ preventScroll: true });
          }
        }}
        className={cn(
          "relative flex items-center w-full bg-surface-container-low border border-outline-variant/30 rounded-2xl cursor-pointer transition-all focus-within:ring-2 focus-within:ring-primary/20",
          disabled && "opacity-50 cursor-not-allowed pointer-events-none"
        )}
      >
        <input
          {...inputProps}
          ref={inputRef}
          type="text"
          value={isOpen ? search : selectedLabel}
          onChange={(e) => {
            if (!isOpen) setIsOpen(true);
            edited.current = true;
            setSearch(e.target.value);
            if (!explicitSelection && allowCustom && !commitOnSelection) {
              onChange(e.target.value);
            }
          }}
          onFocus={() => {
            setIsOpen(true);
            setSearch(explicitSelection ? '' : selectedLabel || '');
          }}
          onBlur={() => {
            if (!explicitSelection && allowCustom && edited.current) {
              const typed = search.trim();
              const exact = normalizedOptions.find((option) => option.label.toLowerCase() === typed.toLowerCase());
              const next = exact?.value ?? typed;
              if (next !== value) onChange(next);
            }
            edited.current = false;
            setIsOpen(false);
          }}
          role="combobox"
          aria-label={inputProps?.id ? undefined : placeholder}
          aria-expanded={isOpen}
          aria-controls={isOpen ? menuId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={isOpen && filteredOptions[highlightedIndex] ? `${menuId}-${highlightedIndex}` : undefined}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={disabled}
          className="w-full bg-transparent px-5 py-3 pr-12 text-sm font-bold outline-none border-none text-on-surface placeholder:text-secondary/40 rounded-2xl"
        />
        
        <div className="absolute right-4 flex items-center gap-1">
          {(!disabled && (value || search)) && (
            <button 
              type="button"
              aria-label="Clear selection"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                edited.current = false;
                onChange('');
                setSearch('');
              }}
              className="p-1 text-secondary/40 hover:text-secondary transition-all"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <ChevronDown className={cn("w-4 h-4 text-secondary/70 transition-transform duration-200 pointer-events-none", isOpen && "rotate-180")} />
        </div>
      </div>

      {isOpen && !disabled && createPortal(
          <div
            data-html2canvas-ignore={explicitSelection || undefined}
            id={menuId}
            ref={menuRef}
            role="listbox"
            style={position}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => event.stopPropagation()}
            className="fixed z-[150] overflow-y-auto overscroll-contain rounded-2xl border border-outline-variant/50 bg-surface p-2 shadow-2xl scrollbar-thin"
          >
            {/* Show custom option pill if allowCustom is true and user typed non-matching text */}
            {allowCustom && search.trim() && !hasExactMatch && (
              <div 
                className="flex items-center justify-between px-4 py-2.5 rounded-xl text-xs font-bold text-primary hover:bg-primary/10 cursor-pointer border border-dashed border-primary/30 mb-1.5 transition-all"
                onClick={() => {
                  edited.current = false;
                  onChange(search.trim());
                  setSearch(search.trim());
                  setIsOpen(false);
                }}
              >
                <span>Use custom: <strong className="text-on-surface">"{search.trim()}"</strong></span>
                <span className="text-[9px] uppercase tracking-wider bg-primary/15 text-primary px-2 py-0.5 rounded-md font-mono">Select</span>
              </div>
            )}

            {filteredOptions.length === 0 ? (
              allowCustom && search.trim() ? null : (
                <div className="px-4 py-3 text-xs text-secondary/50 font-bold text-center">
                  No matching options registered
                </div>
              )
            ) : (
              filteredOptions.map((option, index) => {
                const isSelected = option.value === value;
                const isHighlighted = index === highlightedIndex;
                return (
                  <div
                    key={option.value}
                    id={`${menuId}-${index}`}
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => handleSelect(option)}
                    className={cn(
                      "flex items-center justify-between px-4 py-2.5 rounded-xl text-sm font-bold cursor-pointer transition-all",
                      isSelected ? "bg-primary text-on-primary" : "text-on-surface hover:bg-on-background/5",
                      isHighlighted && !isSelected && "bg-primary/5 text-primary"
                    )}
                  >
                    <span>{option.label}</span>
                    {isSelected && <Check className="w-4 h-4" />}
                  </div>
                );
              })
            )}
          </div>,
          containerRef.current?.closest('dialog') || document.body,
      )}
    </div>
  );
}
