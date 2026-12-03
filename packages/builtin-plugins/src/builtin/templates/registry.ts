/**
 * Template Registry and Management
 *
 * Centralizes template metadata and access for the builtin templates system.
 * This module bridges core template definitions with plugin registration.
 */

import { getTemplateStyle, templateMap, type TemplateKind } from "../../templates/defs";
import type { TemplateDefinition } from "../../templates/defs";

/**
 * Template registry that exposes core template definitions.
 * Allows safe access and future extensibility (custom templates, version control, etc.)
 */
export class TemplateRegistry {
  /**
   * Get template definition by kind
   */
  static getTemplate(kind: TemplateKind): TemplateDefinition | null {
    if (!templateMap[kind]) return null;
    return templateMap[kind]();
  }

  /**
   * Get style for a flow node kind (used when inserting templates)
   */
  static getNodeStyle = getTemplateStyle;

  /**
   * Check if a template kind is valid
   */
  static isValidKind(kind: string): kind is TemplateKind {
    return Object.hasOwn(templateMap, kind);
  }
}
