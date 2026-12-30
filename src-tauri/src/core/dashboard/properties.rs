//! YAML frontmatter as inert JSON. Never use an alias-expanding YAML loader.
use serde_json::{Map, Number, Value};
use yaml_rust2::{
    parser::{Event, Parser, Tag},
    scanner::TScalarStyle,
    Yaml,
};

const MAX_BYTES: usize = 64 * 1024;
const MAX_DEPTH: usize = 8;
const MAX_EVENTS: usize = 2048;
const JS_SAFE_INTEGER: u64 = (1 << 53) - 1;

pub(super) fn parse(text: &str) -> Option<Map<String, Value>> {
    if text.len() > MAX_BYTES {
        return None;
    }
    let mut reader = Properties {
        parser: Parser::new_from_str(text),
        remaining: MAX_EVENTS,
    };
    if reader.next()? != Event::StreamStart || reader.next()? != Event::DocumentStart {
        return None;
    }
    let Value::Object(object) = reader.value(0)? else {
        return None;
    };
    if reader.next()? != Event::DocumentEnd || reader.next()? != Event::StreamEnd {
        return None;
    }
    Some(object)
}

struct Properties<'a> {
    parser: Parser<std::str::Chars<'a>>,
    remaining: usize,
}

impl Properties<'_> {
    fn next(&mut self) -> Option<Event> {
        self.remaining = self.remaining.checked_sub(1)?;
        self.parser.next_token().ok().map(|(event, _)| event)
    }

    fn value(&mut self, depth: usize) -> Option<Value> {
        if depth > MAX_DEPTH {
            return None;
        }
        match self.next()? {
            Event::Scalar(raw, style, 0, tag) => scalar(raw, style, tag),
            Event::SequenceStart(0, None) => {
                let mut values = Vec::new();
                while self.parser.peek().ok()?.0 != Event::SequenceEnd {
                    values.push(self.value(depth + 1)?);
                }
                self.next()?;
                Some(Value::Array(values))
            }
            Event::MappingStart(0, None) => {
                let mut values = Map::new();
                loop {
                    let key = match self.next()? {
                        Event::MappingEnd => break,
                        Event::Scalar(key, _, 0, None) if !key.is_empty() => key,
                        _ => return None,
                    };
                    let value = self.value(depth + 1)?;
                    // JSON consumers must not accidentally merge JS prototype keys.
                    if !matches!(key.as_str(), "__proto__" | "constructor" | "prototype")
                        && values.insert(key, value).is_some()
                    {
                        return None;
                    }
                }
                Some(Value::Object(values))
            }
            _ => None, // Anchors, aliases, custom tags and complex keys are unsupported.
        }
    }
}

fn scalar(raw: String, style: TScalarStyle, tag: Option<Tag>) -> Option<Value> {
    if let Some(tag) = tag {
        return (tag.handle == "tag:yaml.org,2002:"
            && matches!(tag.suffix.as_str(), "str" | "timestamp"))
        .then_some(Value::String(raw));
    }
    if style != TScalarStyle::Plain {
        return Some(Value::String(raw));
    }
    Some(match Yaml::from_str(&raw) {
        Yaml::Null => Value::Null,
        Yaml::Boolean(value) => Value::Bool(value),
        Yaml::Integer(value) if value.unsigned_abs() <= JS_SAFE_INTEGER => Value::from(value),
        Yaml::Real(ref value) if value.contains(['.', 'e', 'E']) => value
            .parse::<f64>()
            .ok()
            .and_then(Number::from_f64)
            .map_or(Value::String(raw), Value::Number),
        _ if matches!(raw.as_str(), "Null" | "NULL") => Value::Null,
        // Dates, non-finite numbers and integers outside JS precision stay strings.
        _ => Value::String(raw),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn dashboard_properties_bound_yaml_and_keep_it_inert() {
        for invalid in [
            "a: [",
            "[a, b]",
            "a: 1\na: 2",
            "a: &source [a, b]\nb: *source",
            "a: !eval payload",
            "? [a, b]\n: c",
            "a: 1\n---\nb: 2",
        ] {
            assert!(parse(invalid).is_none(), "{invalid}");
        }
        assert!(parse(&format!("value: {}", "x".repeat(MAX_BYTES))).is_none());
        assert!(parse(&format!(
            "value: {}0{}",
            "[".repeat(MAX_DEPTH + 1),
            "]".repeat(MAX_DEPTH + 1),
        ))
        .is_none());
        assert!(parse(&format!("value: [{}0]", "0,".repeat(MAX_EVENTS))).is_none());
        assert_eq!(
            parse(concat!(
                "__proto__: payload\n",
                "nested: {constructor: payload, safe: '<img>'}\n",
                "numbers: [9007199254740993, 18446744073709551615, .inf, 1e4]\n",
                "false_string: !!str false\n",
            ))
            .map(Value::Object),
            Some(json!({
                "nested": {"safe": "<img>"},
                "numbers": ["9007199254740993", "18446744073709551615", ".inf", 10000.0],
                "false_string": "false"
            })),
        );
    }
}
