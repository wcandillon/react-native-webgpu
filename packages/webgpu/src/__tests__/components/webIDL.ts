import fs from "fs";

import { parse } from "webidl2";
import type {
  AttributeMemberType,
  ExtendedAttribute,
  FieldType,
  IDLTypeDescription,
  NamespaceType,
  OperationMemberType,
  ValueDescription,
} from "webidl2";

// What the tests want to know of a WebIDL file: mixins and partial definitions
// are merged into their interface, inherited members into their dictionary, and
// typedefs are resolved.

export interface IntegerType {
  bits: 8 | 16 | 32 | 64;
  signed: boolean;
  // What happens to a number out of range.
  conversion: "EnforceRange" | "Clamp" | "wrap";
}

export interface Member {
  name: string;
  required: boolean;
  // As written: 1, "auto", false, {} or [] for an empty dictionary or sequence.
  default?: string;
  // Of the member itself, or of the elements for a sequence.
  integer?: IntegerType;
  isSequence: boolean;
}

export interface Operation {
  name: string;
  // An array for each overload.
  overloads: Member[][];
}

const INTEGERS: Record<string, IntegerType["bits"]> = {
  octet: 8,
  byte: 8,
  short: 16,
  "unsigned short": 16,
  long: 32,
  "unsigned long": 32,
  "long long": 64,
  "unsigned long long": 64,
};

const defaultOf = (value: ValueDescription | null) => {
  switch (value?.type) {
    case undefined:
      return undefined;
    case "dictionary":
      return "{}";
    case "sequence":
      return "[]";
    case "null":
      return "null";
    default:
      return String((value as { value: unknown }).value);
  }
};

export const readIDL = (file: string) => {
  const definitions = parse(fs.readFileSync(file, "utf-8"));

  const typedefs = new Map<string, IDLTypeDescription>();
  const enums = new Map<string, string[]>();
  const dictionaryFields = new Map<string, FieldType[]>();
  const parents = new Map<string, string>();
  const mixins = new Map<string, string[]>();
  const bodies = new Map<
    string,
    (AttributeMemberType | OperationMemberType)[]
  >();
  const namespaces = new Map<string, string[]>();
  const append = <T>(map: Map<string, T[]>, key: string, values: T[]) =>
    map.set(key, [...(map.get(key) ?? []), ...values]);

  for (const definition of definitions) {
    switch (definition.type) {
      case "typedef":
        typedefs.set(definition.name, definition.idlType);
        break;
      case "enum":
        enums.set(
          definition.name,
          definition.values.map(({ value }) => value),
        );
        break;
      case "dictionary":
        append(dictionaryFields, definition.name, definition.members);
        if (definition.inheritance) {
          parents.set(definition.name, definition.inheritance);
        }
        break;
      case "interface":
      case "interface mixin":
        append(
          bodies,
          definition.name,
          (definition.members as { type: string }[]).filter(
            ({ type }) => type === "attribute" || type === "operation",
          ) as (AttributeMemberType | OperationMemberType)[],
        );
        break;
      case "includes":
        append(mixins, definition.target, [definition.includes]);
        break;
      case "namespace":
        append(
          namespaces,
          definition.name,
          (definition as NamespaceType).members.map(
            (member) => (member as { name: string }).name,
          ),
        );
        break;
    }
  }

  const integerOf = (
    type: IDLTypeDescription,
    attributes: ExtendedAttribute[] = [],
  ): IntegerType | undefined => {
    const all = [...attributes, ...type.extAttrs];
    if (typeof type.idlType !== "string") {
      return type.generic === "sequence"
        ? integerOf(type.idlType[0], all)
        : undefined;
    }
    const alias = typedefs.get(type.idlType);
    if (alias) {
      return integerOf(alias, all);
    }
    const bits = INTEGERS[type.idlType];
    if (!bits) {
      return undefined;
    }
    const conversion = (["EnforceRange", "Clamp"] as const).find((name) =>
      all.some((attribute) => attribute.name === name),
    );
    return {
      bits,
      signed: /^(byte|short|long)/.test(type.idlType),
      conversion: conversion ?? "wrap",
    };
  };

  const ownMembers = (name: string) =>
    [name, ...(mixins.get(name) ?? [])].flatMap(
      (part) => bodies.get(part) ?? [],
    );

  const dictionary = (name: string): Member[] => {
    const parent = parents.get(name);
    return [
      ...(parent ? dictionary(parent) : []),
      ...(dictionaryFields.get(name) ?? []).map((field) => ({
        name: field.name,
        required: field.required,
        default: defaultOf(field.default),
        integer: integerOf(field.idlType, field.extAttrs),
        isSequence: field.idlType.generic === "sequence",
      })),
    ];
  };

  return {
    enums,
    namespaces,
    dictionaries: Array.from(dictionaryFields.keys()),
    interfaces: Array.from(bodies.keys()).filter(
      (name) =>
        !Array.from(mixins.values()).some((names) => names.includes(name)),
    ),
    dictionary,
    membersOf: (name: string) =>
      Array.from(
        new Set(
          ownMembers(name)
            .map((member) => member.name)
            .filter((member): member is string => !!member),
        ),
      ),
    operationsOf: (name: string): Operation[] => {
      const operations = new Map<string, Member[][]>();
      for (const member of ownMembers(name)) {
        if (member.type === "operation" && member.name) {
          append(operations, member.name, [
            member.arguments.map((argument) => ({
              name: argument.name,
              required: !argument.optional,
              default: defaultOf(argument.default),
              integer: integerOf(argument.idlType, argument.extAttrs),
              isSequence: argument.idlType.generic === "sequence",
            })),
          ]);
        }
      }
      return Array.from(operations, ([operation, overloads]) => ({
        name: operation,
        overloads,
      }));
    },
  };
};
